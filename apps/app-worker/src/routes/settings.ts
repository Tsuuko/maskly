import {
  type DestinationStatus,
  type Domain,
  GENERATION_MODES,
  MAX_BLOCKED_SENDERS_PER_TYPE,
  normalizeBlockedSenderAddress,
  normalizeBlockedSenderDomain,
  normalizeDomain,
  normalizeSubjectPattern,
  parseJsonArray,
  randomId,
  validateBlockedSenderAddress,
  validateBlockedSenderDomain,
  validateDomain,
  validateRandomLength,
  validateSubjectPattern,
} from "@maskly/shared";
import { Hono } from "hono";
import { ApiError, asRecord, ok, optionalString, placeholders, stringArray } from "../http.js";
import type { AppBindings } from "../types.js";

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
  updated_at: string;
};
type DestinationRow = {
  id: string;
  email: string;
  status: DestinationStatus;
  last_synced_at: string;
};
type CloudflareAddress = { id: string; email: string; verified?: string | null; created?: string };
type CloudflareResponse<T = CloudflareAddress[]> = {
  success: boolean;
  result?: T;
  result_info?: { total_pages?: number };
  errors?: Array<{ message?: string }>;
};
type FetchFunction = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type BoundQuery = { query: string; values: unknown[] };

const DESTINATIONS_PER_UPSERT = 16;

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
    emailWorkerMetricsUrl: `https://dash.cloudflare.com/${encodeURIComponent(c.env.CLOUDFLARE_ACCOUNT_ID)}/workers/services/view/maskly-email/production/metrics`,
    defaultDestinationId: settings.default_destination_id,
    catchAllDestinationIds: parseJsonArray(settings.catch_all_destination_ids),
    defaultGenerationMode: settings.default_generation_mode,
    defaultSiteRandomLength: settings.default_site_random_length,
    defaultRandomLength: settings.default_random_length,
    defaultIncrementalPrefix: settings.default_incremental_prefix === 1,
    blockedSenderAddresses: parseJsonArray(settings.blocked_sender_addresses),
    blockedSenderDomains: parseJsonArray(settings.blocked_sender_domains),
    blockedSubjectPatterns: parseJsonArray(settings.blocked_subject_patterns),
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
  const blockedSenderAddresses = blockedSenderList(
    body.blockedSenderAddresses === undefined
      ? parseJsonArray(current.blocked_sender_addresses)
      : blockedSenderInput(body.blockedSenderAddresses, "address"),
    "address",
  );
  const blockedSenderDomains = blockedSenderList(
    body.blockedSenderDomains === undefined
      ? parseJsonArray(current.blocked_sender_domains)
      : blockedSenderInput(body.blockedSenderDomains, "domain"),
    "domain",
  );
  const selectedIds = [
    ...new Set([...(defaultDestinationId ? [defaultDestinationId] : []), ...catchAllIds]),
  ];
  await requireVerified(c.env.DB, selectedIds);

  await c.env.DB.prepare(
    `UPDATE settings SET default_destination_id = ?, catch_all_destination_ids = ?, default_generation_mode = ?, default_site_random_length = ?, default_random_length = ?, default_incremental_prefix = ?, blocked_sender_addresses = ?, blocked_sender_domains = ?, updated_at = ? WHERE id = 1`,
  )
    .bind(
      defaultDestinationId,
      JSON.stringify(catchAllIds),
      mode,
      siteLength,
      randomLength,
      incrementalPrefix ? 1 : 0,
      JSON.stringify(blockedSenderAddresses),
      JSON.stringify(blockedSenderDomains),
      new Date().toISOString(),
    )
    .run();
  return ok(c, { updated: true });
});

settingsRoutes.get("/blocking", async (c) => {
  const settings = await c.env.DB.prepare(
    "SELECT blocked_sender_addresses, blocked_sender_domains, blocked_subject_patterns FROM settings WHERE id = 1",
  ).first<{
    blocked_sender_addresses: string;
    blocked_sender_domains: string;
    blocked_subject_patterns: string;
  }>();
  if (!settings) throw new ApiError(500, "SETTINGS_MISSING", "Settings row is missing.");
  return ok(c, {
    blockedSenderAddresses: parseJsonArray(settings.blocked_sender_addresses),
    blockedSenderDomains: parseJsonArray(settings.blocked_sender_domains),
    blockedSubjectPatterns: parseJsonArray(settings.blocked_subject_patterns),
  });
});

settingsRoutes.patch("/blocking", async (c) => {
  const body = asRecord(await c.req.json<unknown>());
  const current = await c.env.DB.prepare(
    "SELECT blocked_sender_addresses, blocked_sender_domains, blocked_subject_patterns FROM settings WHERE id = 1",
  ).first<{
    blocked_sender_addresses: string;
    blocked_sender_domains: string;
    blocked_subject_patterns: string;
  }>();
  if (!current) throw new ApiError(500, "SETTINGS_MISSING", "Settings row is missing.");

  const blockedSenderAddresses = blockedSenderList(
    body.blockedSenderAddresses === undefined
      ? parseJsonArray(current.blocked_sender_addresses)
      : blockedSenderInput(body.blockedSenderAddresses, "address"),
    "address",
  );
  const blockedSenderDomains = blockedSenderList(
    body.blockedSenderDomains === undefined
      ? parseJsonArray(current.blocked_sender_domains)
      : blockedSenderInput(body.blockedSenderDomains, "domain"),
    "domain",
  );
  const blockedSubjectPatterns = subjectPatternList(
    body.blockedSubjectPatterns === undefined
      ? parseJsonArray(current.blocked_subject_patterns)
      : subjectPatternInput(body.blockedSubjectPatterns),
  );

  await c.env.DB.prepare(
    `UPDATE settings SET blocked_sender_addresses = ?, blocked_sender_domains = ?, blocked_subject_patterns = ?, updated_at = ? WHERE id = 1`,
  )
    .bind(
      JSON.stringify(blockedSenderAddresses),
      JSON.stringify(blockedSenderDomains),
      JSON.stringify(blockedSubjectPatterns),
      new Date().toISOString(),
    )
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

// --- Domains -----------------------------------------------------------------
// Manual domain registration. Adding a domain here only makes the app accept
// mail for it once Cloudflare Email Routing's catch-all for that domain points
// at the email worker (the manual Cloudflare step is unavoidable).

settingsRoutes.post("/domains", async (c) => {
  const body = asRecord(await c.req.json<unknown>());
  if (typeof body.domain !== "string" || !body.domain.trim())
    throw new ApiError(400, "INVALID_INPUT", "domain must be a non-empty string.");
  const raw = body.domain;
  const error = validateDomain(raw);
  if (error) throw new ApiError(400, "INVALID_DOMAIN", error);
  const domain = normalizeDomain(raw);
  const id = randomId("dom");
  const now = new Date().toISOString();
  // First domain becomes the default; later additions stay non-default.
  const row = await c.env.DB.prepare(
    "INSERT INTO domains (id, domain, is_default, created_at, updated_at) SELECT ?, ?, CASE WHEN EXISTS (SELECT 1 FROM domains) THEN 0 ELSE 1 END, ?, ? WHERE NOT EXISTS (SELECT 1 FROM domains WHERE domain = ? COLLATE NOCASE) RETURNING id",
  )
    .bind(id, domain, now, now, domain)
    .first<{ id: string }>();
  if (!row) throw new ApiError(409, "DOMAIN_ALREADY_EXISTS", "Domain already registered.");
  return ok(c, { id: row.id, domain }, 201);
});

settingsRoutes.delete("/domains/:id", async (c) => {
  const id = c.req.param("id");
  const row = await c.env.DB.prepare("SELECT id, is_default FROM domains WHERE id = ?")
    .bind(id)
    .first<{ id: string; is_default: number }>();
  if (!row) throw new ApiError(404, "DOMAIN_NOT_FOUND", "Domain not found.");
  const total = await c.env.DB.prepare("SELECT COUNT(*) AS count FROM domains").first<{
    count: number;
  }>();
  if ((total?.count ?? 0) <= 1)
    throw new ApiError(400, "LAST_DOMAIN", "At least one domain must remain.");
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM domains WHERE id = ?").bind(id),
    // Promote another domain to default so alias creation always has one.
    ...(row.is_default === 1
      ? [
          c.env.DB.prepare(
            "UPDATE domains SET is_default = 1, updated_at = ? WHERE id = (SELECT id FROM domains ORDER BY created_at, id LIMIT 1)",
          ).bind(new Date().toISOString()),
        ]
      : []),
  ]);
  return ok(c, { deleted: true });
});

settingsRoutes.patch("/domains/:id", async (c) => {
  const body = asRecord(await c.req.json<unknown>());
  if (body.isDefault !== true)
    throw new ApiError(400, "INVALID_INPUT", "Only { isDefault: true } is supported.");
  const id = c.req.param("id");
  const exists = await c.env.DB.prepare("SELECT 1 FROM domains WHERE id = ?").bind(id).first();
  if (!exists) throw new ApiError(404, "DOMAIN_NOT_FOUND", "Domain not found.");
  const now = new Date().toISOString();
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE domains SET is_default = 0").bind(),
    c.env.DB.prepare("UPDATE domains SET is_default = 1, updated_at = ? WHERE id = ?").bind(
      now,
      id,
    ),
  ]);
  return ok(c, { updated: true });
});

settingsRoutes.post("/domains/sync", async (c) => {
  const verifiedDomains = await fetchRoutingDomains(
    c.env.CLOUDFLARE_ACCOUNT_ID,
    c.env.EMAIL_WORKER_NAME,
    c.env.EMAIL_ROUTING_API_TOKEN,
  );
  const verifiedSet = new Set(verifiedDomains);
  const existing = await c.env.DB.prepare("SELECT id, domain FROM domains").all<{
    id: string;
    domain: string;
  }>();
  const existingSet = new Set(existing.results.map((row) => row.domain.toLowerCase()));
  const syncedAt = new Date().toISOString();
  // Refresh each domain's verified flag from Cloudflare; insert any new ones.
  // Additive only: sync never removes a domain or changes the default, so a
  // disabled catch-all or manual removal never orphans existing aliases.
  const statements: D1PreparedStatement[] = existing.results.map((row) =>
    c.env.DB.prepare("UPDATE domains SET verified = ?, updated_at = ? WHERE id = ?").bind(
      verifiedSet.has(row.domain.toLowerCase()) ? 1 : 0,
      syncedAt,
      row.id,
    ),
  );
  const added = verifiedDomains.filter((domain) => !existingSet.has(domain));
  for (const domain of added) {
    statements.push(
      c.env.DB.prepare(
        "INSERT INTO domains (id, domain, is_default, verified, created_at, updated_at) VALUES (?, ?, 0, 1, ?, ?)",
      ).bind(randomId("dom"), domain, syncedAt, syncedAt),
    );
  }
  if (statements.length) await c.env.DB.batch(statements);
  const unverified = existing.results.filter(
    (row) => !verifiedSet.has(row.domain.toLowerCase()),
  ).length;
  return ok(c, {
    syncedAt,
    count: verifiedDomains.length,
    added: added.length,
    unverified,
  });
});

export async function fetchCloudflareAddresses(
  accountId: string,
  apiToken: string,
  fetcher: FetchFunction = fetch,
): Promise<CloudflareAddress[]> {
  const addresses = new Map<string, CloudflareAddress>();
  let page = 1;
  for (;;) {
    const url = new URL(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/email/routing/addresses`,
    );
    url.searchParams.set("page", String(page));
    const response = await fetcher(url, {
      headers: { Authorization: `Bearer ${apiToken}` },
    });
    const payload = await response.json<CloudflareResponse>();
    if (!response.ok || !payload.success || !payload.result) {
      throw new ApiError(
        500,
        "DESTINATION_SYNC_FAILED",
        payload.errors?.[0]?.message ?? "Cloudflare destination sync failed.",
      );
    }
    for (const address of payload.result) addresses.set(address.email.toLowerCase(), address);
    const totalPages = payload.result_info?.total_pages;
    if (totalPages === undefined) break;
    if (!Number.isSafeInteger(totalPages) || totalPages < 0) {
      throw new ApiError(500, "DESTINATION_SYNC_FAILED", "Cloudflare returned invalid pagination.");
    }
    if (totalPages <= page) break;
    page++;
  }
  return [...addresses.values()];
}

type CloudflareZone = { id: string; name: string };
type CatchAllRule = { enabled?: boolean; actions?: Array<{ type: string; value?: string[] }> };

// Domains whose enabled catch-all rule forwards to this worker, discovered by
// listing the account's zones and inspecting each catch-all action.
export async function fetchRoutingDomains(
  accountId: string,
  workerName: string,
  apiToken: string,
  fetcher: FetchFunction = fetch,
): Promise<string[]> {
  const zones: CloudflareZone[] = [];
  let page = 1;
  for (;;) {
    const url = new URL("https://api.cloudflare.com/client/v4/zones");
    url.searchParams.set("account.id", accountId);
    url.searchParams.set("page", String(page));
    url.searchParams.set("per_page", "50");
    const response = await fetcher(url, { headers: { Authorization: `Bearer ${apiToken}` } });
    const payload = await response.json<CloudflareResponse<CloudflareZone[]>>();
    if (!response.ok || !payload.success || !payload.result) {
      throw new ApiError(
        500,
        "DOMAIN_SYNC_FAILED",
        payload.errors?.[0]?.message ?? "Cloudflare zone lookup failed.",
      );
    }
    zones.push(...payload.result);
    const totalPages = payload.result_info?.total_pages;
    if (totalPages === undefined || totalPages <= page) break;
    page++;
  }

  const domains: string[] = [];
  for (const zone of zones) {
    const url = `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zone.id)}/email/routing/rules/catch_all`;
    const response = await fetcher(url, { headers: { Authorization: `Bearer ${apiToken}` } });
    if (response.status === 404) continue; // email routing not configured for this zone
    const payload = await response.json<CloudflareResponse<CatchAllRule>>();
    if (!response.ok || !payload.success || !payload.result) {
      throw new ApiError(
        500,
        "DOMAIN_SYNC_FAILED",
        payload.errors?.[0]?.message ??
          `catch-all lookup for zone ${zone.id} failed (HTTP ${response.status}).`,
      );
    }
    const rule = payload.result;
    if (
      rule.enabled &&
      rule.actions?.some((action) => action.type === "worker" && action.value?.includes(workerName))
    ) {
      domains.push(zone.name.toLowerCase());
    }
  }
  return domains;
}

export function destinationSyncQueries(
  addresses: CloudflareAddress[],
  syncedAt: string,
): BoundQuery[] {
  const queries: BoundQuery[] = [
    {
      query: "UPDATE destinations SET status = 'unavailable', updated_at = ?, last_synced_at = ?",
      values: [syncedAt, syncedAt],
    },
  ];
  for (let offset = 0; offset < addresses.length; offset += DESTINATIONS_PER_UPSERT) {
    const chunk = addresses.slice(offset, offset + DESTINATIONS_PER_UPSERT);
    const rows = chunk.map(() => "(?, ?, ?, ?, ?, ?)").join(", ");
    queries.push({
      query: `INSERT INTO destinations (id, cloudflare_address_id, email, status, last_synced_at, updated_at) VALUES ${rows} ON CONFLICT(email) DO UPDATE SET cloudflare_address_id = excluded.cloudflare_address_id, status = excluded.status, last_synced_at = excluded.last_synced_at, updated_at = excluded.updated_at`,
      values: chunk.flatMap((address) => {
        const status: DestinationStatus = address.verified ? "verified" : "pending";
        return [
          randomId("dst"),
          address.id,
          address.email.toLowerCase(),
          status,
          syncedAt,
          syncedAt,
        ];
      }),
    });
  }
  return queries;
}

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

function blockedSenderInput(value: unknown, type: "address" | "domain"): string[] {
  const field = type === "address" ? "blockedSenderAddresses" : "blockedSenderDomains";
  if (!Array.isArray(value)) {
    throw new ApiError(400, "INVALID_INPUT", `${field} must be an array of strings.`);
  }
  if (value.length > MAX_BLOCKED_SENDERS_PER_TYPE) {
    throw new ApiError(
      400,
      "TOO_MANY_BLOCKED_SENDERS",
      `At most ${MAX_BLOCKED_SENDERS_PER_TYPE} blocked sender ${type === "address" ? "addresses" : "domains"} are allowed.`,
    );
  }
  if (!value.every((item) => typeof item === "string")) {
    throw new ApiError(400, "INVALID_INPUT", `${field} must be an array of strings.`);
  }
  return [...new Set(value)];
}

function blockedSenderList(values: string[], type: "address" | "domain"): string[] {
  const normalize =
    type === "address" ? normalizeBlockedSenderAddress : normalizeBlockedSenderDomain;
  const validate = type === "address" ? validateBlockedSenderAddress : validateBlockedSenderDomain;
  const normalized = [...new Set(values.map(normalize).filter(Boolean))];
  if (normalized.length > MAX_BLOCKED_SENDERS_PER_TYPE) {
    throw new ApiError(
      400,
      "TOO_MANY_BLOCKED_SENDERS",
      `At most ${MAX_BLOCKED_SENDERS_PER_TYPE} blocked sender ${type === "address" ? "addresses" : "domains"} are allowed.`,
    );
  }
  for (const value of normalized) {
    const error = validate(value);
    if (error) throw new ApiError(400, "INVALID_BLOCKED_SENDER", `${value}: ${error}`);
  }
  return normalized.sort();
}

function subjectPatternInput(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new ApiError(400, "INVALID_INPUT", "blockedSubjectPatterns must be an array of strings.");
  }
  if (value.length > MAX_BLOCKED_SENDERS_PER_TYPE) {
    throw new ApiError(
      400,
      "TOO_MANY_BLOCKED_SENDERS",
      `At most ${MAX_BLOCKED_SENDERS_PER_TYPE} subject patterns are allowed.`,
    );
  }
  return [...new Set(value)];
}

function subjectPatternList(values: string[]): string[] {
  const normalized = [...new Set(values.map(normalizeSubjectPattern).filter(Boolean))];
  if (normalized.length > MAX_BLOCKED_SENDERS_PER_TYPE) {
    throw new ApiError(
      400,
      "TOO_MANY_BLOCKED_SENDERS",
      `At most ${MAX_BLOCKED_SENDERS_PER_TYPE} subject patterns are allowed.`,
    );
  }
  for (const value of normalized) {
    const error = validateSubjectPattern(value);
    if (error) throw new ApiError(400, "INVALID_BLOCKED_SUBJECT", `${value}: ${error}`);
  }
  return normalized.sort();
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
