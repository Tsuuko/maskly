import {
  type Domain,
  GENERATION_MODES,
  parseJsonArray,
  validateRandomLength,
} from "@maskly/shared";
import { Hono } from "hono";
import { ApiError, asRecord, ok, optionalString, placeholders, stringArray } from "../http.js";
import type { AppBindings } from "../types.js";
import { blockedSenderList } from "./blocking.js";
import { destinationSyncQueries, fetchCloudflareAddresses } from "./cloudflare.js";

type SettingsRow = {
  default_destination_id: string | null;
  catch_all_destination_ids: string;
  default_generation_mode: "site_random" | "random" | "manual";
  default_site_random_length: number;
  default_random_length: number;
  default_incremental_prefix: number;
  blocked_sender_addresses: string;
  blocked_sender_domains: string;
  blocked_subject_patterns: string;
  all_blocked_subject_patterns: string;
  updated_at: string;
};
type DomainRow = {
  id: string;
  domain: string;
  is_default: number;
  verified: number;
  created_at: string;
  updated_at: string;
};

function mapDomain(row: DomainRow): Domain {
  return {
    id: row.id,
    domain: row.domain,
    isDefault: row.is_default === 1,
    verified: row.verified === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

type DestinationRow = {
  id: string;
  email: string;
  status: string;
  last_synced_at: string;
};

export const settingsRoutes = new Hono<AppBindings>();

settingsRoutes.get("/settings", async (c) => {
  const [settings, destinations] = await Promise.all([
    c.env.DB.prepare("SELECT * FROM settings WHERE id = 1").first<SettingsRow>(),
    c.env.DB.prepare(
      "SELECT id, email, status, last_synced_at FROM destinations ORDER BY email",
    ).all<DestinationRow>(),
  ]);
  if (!settings) throw new ApiError(500, "SETTINGS_MISSING", "Settings row is missing.");
  const domainRows = await c.env.DB.prepare(
    "SELECT id, domain, is_default, verified, created_at, updated_at FROM domains ORDER BY is_default DESC, domain",
  ).all<DomainRow>();
  const domains = domainRows.results.map(mapDomain);
  return ok(c, {
    domains,
    emailWorkerMetricsUrl: `https://dash.cloudflare.com/${encodeURIComponent(c.env.CLOUDFLARE_ACCOUNT_ID)}/workers/services/view/${encodeURIComponent(c.env.EMAIL_WORKER_NAME)}/production/metrics`,
    defaultDestinationId: settings.default_destination_id,
    catchAllDestinationIds: parseJsonArray(settings.catch_all_destination_ids),
    defaultGenerationMode: settings.default_generation_mode,
    defaultSiteRandomLength: settings.default_site_random_length,
    defaultRandomLength: settings.default_random_length,
    defaultIncrementalPrefix: settings.default_incremental_prefix === 1,
    blockedSenderAddresses: parseJsonArray(settings.blocked_sender_addresses),
    blockedSenderDomains: parseJsonArray(settings.blocked_sender_domains),
    blockedSubjectPatterns: parseJsonArray(settings.blocked_subject_patterns),
    allBlockedSubjectPatterns: parseJsonArray(settings.all_blocked_subject_patterns),
    lastDestinationSyncAt: destinations.results[0]?.last_synced_at ?? null,
    destinations: destinations.results.map(({ id, email, status }) => ({ id, email, status })),
  });
});

settingsRoutes.patch("/settings", async (c) => {
  const body = asRecord(await c.req.json<unknown>());
  const current = await c.env.DB.prepare(
    "SELECT * FROM settings WHERE id = 1",
  ).first<SettingsRow>();
  if (!current) throw new ApiError(500, "SETTINGS_MISSING", "Settings row is missing.");

  const defaultDestinationId =
    body.defaultDestinationId === undefined
      ? current.default_destination_id
      : optionalString(body.defaultDestinationId, "defaultDestinationId");
  const catchAllIds =
    body.catchAllDestinationIds === undefined
      ? parseJsonArray(current.catch_all_destination_ids)
      : stringArray(body.catchAllDestinationIds, "catchAllDestinationIds");
  const mode = body.defaultGenerationMode ?? current.default_generation_mode;
  if (typeof mode !== "string" || !GENERATION_MODES.includes(mode as never)) {
    throw new ApiError(400, "INVALID_GENERATION_MODE", "Invalid default generation mode.");
  }
  const siteLength = numberField(body.defaultSiteRandomLength, current.default_site_random_length);
  const randomLength = numberField(body.defaultRandomLength, current.default_random_length);
  if (validateRandomLength(siteLength) || validateRandomLength(randomLength)) {
    throw new ApiError(400, "INVALID_RANDOM_LENGTH", "Random lengths must be between 4 and 32.");
  }
  const incrementalPrefix = booleanField(
    body.defaultIncrementalPrefix,
    current.default_incremental_prefix === 1,
  );
  const blockedSenderAddresses = await blockedSenderList(
    body.blockedSenderAddresses === undefined
      ? parseJsonArray(current.blocked_sender_addresses)
      : blockedSenderInput(body.blockedSenderAddresses),
    "address",
  );
  const blockedSenderDomains = await blockedSenderList(
    body.blockedSenderDomains === undefined
      ? parseJsonArray(current.blocked_sender_domains)
      : blockedSenderInput(body.blockedSenderDomains),
    "domain",
  );
  const selectedIds = [
    ...new Set([
      ...(body.defaultDestinationId !== undefined && defaultDestinationId
        ? [defaultDestinationId]
        : []),
      ...(body.catchAllDestinationIds !== undefined ? catchAllIds : []),
    ]),
  ];
  await requireVerified(c.env.DB, selectedIds);

  // Column names come only from this allowlist, never from request keys.
  const fields: Array<[string, string, string | number | null]> = [
    ["defaultDestinationId", "default_destination_id", defaultDestinationId ?? null],
    ["catchAllDestinationIds", "catch_all_destination_ids", JSON.stringify(catchAllIds)],
    ["defaultGenerationMode", "default_generation_mode", mode],
    ["defaultSiteRandomLength", "default_site_random_length", siteLength],
    ["defaultRandomLength", "default_random_length", randomLength],
    ["defaultIncrementalPrefix", "default_incremental_prefix", incrementalPrefix ? 1 : 0],
    ["blockedSenderAddresses", "blocked_sender_addresses", JSON.stringify(blockedSenderAddresses)],
    ["blockedSenderDomains", "blocked_sender_domains", JSON.stringify(blockedSenderDomains)],
  ];
  const updates = fields.filter(([key]) => body[key] !== undefined);
  await c.env.DB.prepare(
    `UPDATE settings SET ${updates.map(([, column]) => `${column} = ?, `).join("")}updated_at = ? WHERE id = 1`,
  )
    .bind(...updates.map(([, , value]) => value), new Date().toISOString())
    .run();
  return ok(c, { updated: true });
});

settingsRoutes.post("/destinations/sync", async (c) => {
  const addresses = await fetchCloudflareAddresses(
    c.env.CLOUDFLARE_ACCOUNT_ID,
    c.env.EMAIL_ROUTING_API_TOKEN,
  );
  const syncedAt = new Date().toISOString();
  const statements = destinationSyncQueries(addresses, syncedAt).map(({ query, values }) =>
    c.env.DB.prepare(query).bind(...values),
  );
  await c.env.DB.batch(statements);
  return ok(c, { syncedAt, count: addresses.length });
});

function numberField(value: unknown, fallback: number): number {
  return value === undefined ? fallback : typeof value === "number" ? value : Number.NaN;
}

function booleanField(value: unknown, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") {
    throw new ApiError(400, "INVALID_INPUT", "defaultIncrementalPrefix must be a boolean.");
  }
  return value;
}

// PATCH /settings accepts blocked sender lists inline; identical validation to
// PATCH /blocking lives in blocking.ts.
function blockedSenderInput(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new ApiError(400, "INVALID_INPUT", "Blocked sender lists must be arrays of strings.");
  }
  return [...new Set(value)];
}

export async function requireVerified(db: D1Database, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const found = await db
    .prepare(
      `SELECT id FROM destinations WHERE status = 'verified' AND id IN (${placeholders(ids.length)})`,
    )
    .bind(...ids)
    .all<{ id: string }>();
  if (found.results.length !== ids.length) {
    throw new ApiError(
      400,
      "DESTINATION_NOT_VERIFIED",
      "Every selected destination must be verified.",
    );
  }
}
