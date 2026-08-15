import {
  ALIAS_STATUSES,
  type AliasStatus,
  GENERATION_MODES,
  type GenerationMode,
  generateLocalPart,
  normalizeDomain,
  normalizeLocalPart,
  randomId,
  siteGenerationKey,
  siteKeyFromUrl,
  validateDomain,
  validateLocalPart,
  validateRandomLength,
} from "@maskly/shared";
import { Hono } from "hono";
import {
  ApiError,
  asRecord,
  empty,
  ok,
  optionalString,
  paged,
  pageParams,
  placeholders,
  stringArray,
} from "../http.js";
import { type AliasRow, mapAlias } from "../mappers.js";
import type { AppBindings } from "../types.js";
import { requireVerified, subjectPatternInput, subjectPatternList } from "./settings.js";

const ALIAS_SELECT = `SELECT a.*, COALESCE((SELECT json_group_array(json_object('id', d.id, 'email', d.email, 'status', d.status)) FROM alias_destinations ad JOIN destinations d ON d.id = ad.destination_id WHERE ad.alias_id = a.id), '[]') AS destinations_json FROM aliases a`;
export const aliasRoutes = new Hono<AppBindings>();

aliasRoutes.get("/aliases/export", async (c) => {
  const statuses = parseStatuses(c.req.query("status") ?? "active,disabled,deleted");
  const rows = await c.env.DB.prepare(
    `${ALIAS_SELECT} WHERE a.status IN (${placeholders(statuses.length)}) ORDER BY a.created_at DESC`,
  )
    .bind(...statuses)
    .all<AliasRow>();
  const aliases = rows.results.map((row) => mapAlias(row));
  if ((c.req.query("format") ?? "json") === "csv") {
    const csv = [
      "alias,label,site_url,status,destinations,received_count,last_received_at,created_at",
      ...aliases.map((alias) =>
        [
          alias.fullAddress,
          alias.label,
          alias.siteUrl,
          alias.status,
          alias.destinations.map((d) => d.email).join(";"),
          alias.receiveCount,
          alias.lastReceivedAt,
          alias.createdAt,
        ]
          .map(csvCell)
          .join(","),
      ),
    ].join("\n");
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="maskly-aliases.csv"',
      },
    });
  }
  return new Response(JSON.stringify(aliases, null, 2), {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": 'attachment; filename="maskly-aliases.json"',
    },
  });
});

aliasRoutes.get("/aliases", async (c) => {
  const url = new URL(c.req.url);
  const { page, limit, offset } = pageParams(url);
  const clauses: string[] = [];
  const bindings: unknown[] = [];
  const statuses = parseStatuses(url.searchParams.get("status") ?? "active");
  clauses.push(`a.status IN (${placeholders(statuses.length)})`);
  bindings.push(...statuses);
  const q = url.searchParams.get("q")?.trim();
  if (q) {
    clauses.push(
      `(a.local_part LIKE ? OR a.label LIKE ? OR a.site_url LIKE ? OR a.note LIKE ? OR EXISTS (SELECT 1 FROM alias_destinations ax JOIN destinations dx ON dx.id = ax.destination_id WHERE ax.alias_id = a.id AND dx.email LIKE ?))`,
    );
    bindings.push(...Array(5).fill(`%${q}%`));
  }
  const siteKey = url.searchParams.get("site_key");
  if (siteKey) {
    clauses.push("a.site_key = ?");
    bindings.push(siteKey);
  }
  const destinationId = url.searchParams.get("destination_id");
  if (destinationId) {
    clauses.push(
      "EXISTS (SELECT 1 FROM alias_destinations af WHERE af.alias_id = a.id AND af.destination_id = ?)",
    );
    bindings.push(destinationId);
  }
  const where = `WHERE ${clauses.join(" AND ")}`;
  const sort = url.searchParams.get("sort") === "oldest" ? "a.created_at ASC" : "a.created_at DESC";
  const [rows, count] = await Promise.all([
    c.env.DB.prepare(`${ALIAS_SELECT} ${where} ORDER BY ${sort} LIMIT ? OFFSET ?`)
      .bind(...bindings, limit, offset)
      .all<AliasRow>(),
    c.env.DB.prepare(`SELECT COUNT(*) AS count FROM aliases a ${where}`)
      .bind(...bindings)
      .first<{ count: number }>(),
  ]);
  return ok(
    c,
    paged(
      rows.results.map((row) => mapAlias(row)),
      page,
      limit,
      count?.count ?? 0,
    ),
  );
});

aliasRoutes.post("/aliases", async (c) => {
  const body = asRecord(await c.req.json<unknown>());
  const requestedMode = body.generationMode;
  if (
    typeof requestedMode !== "string" ||
    !GENERATION_MODES.includes(requestedMode as GenerationMode)
  ) {
    throw new ApiError(400, "INVALID_GENERATION_MODE", "Invalid generation mode.");
  }
  const mode = requestedMode as GenerationMode;
  const destinationIds = stringArray(body.destinationIds, "destinationIds");
  if (destinationIds.length === 0)
    throw new ApiError(400, "DESTINATION_REQUIRED", "At least one destination is required.");
  await requireVerified(c.env.DB, destinationIds);
  const randomLength =
    mode === "manual" ? null : numberOr(body.randomLength, mode === "site_random" ? 6 : 12);
  if (randomLength !== null && validateRandomLength(randomLength))
    throw new ApiError(400, "INVALID_RANDOM_LENGTH", "Random length must be between 4 and 32.");
  const siteUrl = optionalString(body.siteUrl, "siteUrl");
  const siteKey =
    optionalString(body.siteKey, "siteKey") ?? (siteUrl ? siteKeyFromUrl(siteUrl) : null);
  const blockedSubjectPatterns = subjectPatternList(
    body.blockedSubjectPatterns === undefined
      ? []
      : subjectPatternInput(body.blockedSubjectPatterns),
  );
  const siteName = typeof body.siteName === "string" ? body.siteName : undefined;
  if (mode === "site_random" && !siteName?.trim()) {
    throw new ApiError(400, "INVALID_LOCAL_PART", "Site name is required for site_random aliases.");
  }
  if (body.incrementalPrefix !== undefined && typeof body.incrementalPrefix !== "boolean") {
    throw new ApiError(400, "INVALID_INPUT", "incrementalPrefix must be a boolean.");
  }
  let incrementalPrefix = false;
  if (mode === "site_random") {
    if (typeof body.incrementalPrefix === "boolean") {
      incrementalPrefix = body.incrementalPrefix;
    } else {
      const settings = await c.env.DB.prepare(
        "SELECT default_incremental_prefix FROM settings WHERE id = 1",
      ).first<{ default_incremental_prefix: number }>();
      if (!settings) throw new ApiError(500, "SETTINGS_MISSING", "Settings row is missing.");
      incrementalPrefix = settings.default_incremental_prefix === 1;
    }
  }
  const sequenceKey =
    mode === "site_random" ? siteGenerationKey(siteKey ?? undefined, siteName) : null;
  if (mode === "site_random" && !sequenceKey) {
    throw new ApiError(400, "INVALID_LOCAL_PART", "Site name is required for site_random aliases.");
  }
  const domain = await resolveAliasDomain(c.env.DB, body.domain);
  for (let attempt = 0; attempt < (mode === "manual" ? 1 : 10); attempt++) {
    const sequence =
      sequenceKey && incrementalPrefix
        ? await reserveAliasSequence(c.env.DB, sequenceKey, new Date().toISOString())
        : undefined;
    let localPart: string;
    try {
      localPart =
        mode === "manual"
          ? normalizeLocalPart(requiredString(body.localPart, "localPart"))
          : generateLocalPart(mode, {
              ...(siteName !== undefined ? { siteName } : {}),
              randomLength: randomLength ?? 12,
              ...(sequence !== undefined && incrementalPrefix ? { sequence } : {}),
            });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      const message = error instanceof Error ? error.message : "Invalid alias.";
      if (message.includes("exceeds the configured random length")) {
        throw new ApiError(409, "ALIAS_GENERATION_FAILED", message);
      }
      throw new ApiError(400, "INVALID_LOCAL_PART", message);
    }
    const validationError = validateLocalPart(localPart);
    if (validationError) throw new ApiError(400, "INVALID_LOCAL_PART", validationError);
    try {
      const id = randomId("als");
      const now = new Date().toISOString();
      await c.env.DB.batch([
        c.env.DB.prepare(
          `INSERT INTO aliases (id, local_part, domain, label, site_url, site_key, note, generation_mode, random_length, blocked_subject_patterns, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          id,
          localPart,
          domain,
          optionalString(body.label, "label") ?? null,
          siteUrl ?? null,
          siteKey,
          optionalString(body.note, "note") ?? null,
          mode,
          randomLength,
          JSON.stringify(blockedSubjectPatterns),
          now,
          now,
        ),
        ...destinationIds.map((destinationId) =>
          c.env.DB.prepare(
            "INSERT INTO alias_destinations (alias_id, destination_id) VALUES (?, ?)",
          ).bind(id, destinationId),
        ),
      ]);
      return ok(c, await getAlias(c.env.DB, id), 201);
    } catch (error) {
      if (!isUnique(error) || mode === "manual" || attempt === 9)
        throw new ApiError(409, "ALIAS_ALREADY_EXISTS", "Alias already exists.");
    }
  }
  throw new ApiError(409, "ALIAS_GENERATION_FAILED", "Could not generate a unique alias.");
});

aliasRoutes.get("/aliases/numbering", async (c) => {
  const [counters, aliasCounts] = await Promise.all([
    c.env.DB.prepare(
      "SELECT site_key, next_number, updated_at FROM alias_generation_counters",
    ).all<{ site_key: string; next_number: number; updated_at: string }>(),
    c.env.DB.prepare(
      "SELECT site_key, COUNT(*) AS alias_count, MAX(updated_at) AS latest_alias_updated FROM aliases WHERE site_key IS NOT NULL GROUP BY site_key",
    ).all<{
      site_key: string;
      alias_count: number;
      latest_alias_updated: string | null;
    }>(),
  ]);
  return ok(c, mergeNumberingSites(counters.results, aliasCounts.results));
});

aliasRoutes.patch("/aliases/numbering/:siteKey", async (c) => {
  const siteKey = c.req.param("siteKey");
  const body = asRecord(await c.req.json<unknown>());
  const nextNumber = body.nextNumber;
  if (typeof nextNumber !== "number" || !Number.isSafeInteger(nextNumber) || nextNumber < 1) {
    throw new ApiError(400, "INVALID_NUMBER", "Next number must be a positive integer.");
  }
  const known = await c.env.DB.prepare(
    "SELECT 1 FROM alias_generation_counters WHERE site_key = ? UNION SELECT 1 FROM aliases WHERE site_key = ? LIMIT 1",
  )
    .bind(siteKey, siteKey)
    .first();
  if (!known) throw new ApiError(404, "SITE_NOT_FOUND", "Site not found.");
  const now = new Date().toISOString();
  await c.env.DB.prepare(
    "INSERT INTO alias_generation_counters (site_key, next_number, updated_at) VALUES (?, ?, ?) ON CONFLICT(site_key) DO UPDATE SET next_number = excluded.next_number, updated_at = excluded.updated_at",
  )
    .bind(siteKey, nextNumber, now)
    .run();
  const aliasRow = await c.env.DB.prepare(
    "SELECT COUNT(*) AS alias_count FROM aliases WHERE site_key = ?",
  )
    .bind(siteKey)
    .first<{ alias_count: number }>();
  return ok(c, {
    siteKey,
    aliasCount: aliasRow?.alias_count ?? 0,
    nextNumber,
    updatedAt: now,
  });
});

aliasRoutes.delete("/aliases/numbering/:siteKey", async (c) => {
  const siteKey = c.req.param("siteKey");
  await c.env.DB.prepare("DELETE FROM alias_generation_counters WHERE site_key = ?")
    .bind(siteKey)
    .run();
  return empty(c);
});

aliasRoutes.get("/aliases/:id", async (c) => ok(c, await getAlias(c.env.DB, c.req.param("id"))));

aliasRoutes.patch("/aliases/:id", async (c) => {
  const id = c.req.param("id");
  const alias = await getAlias(c.env.DB, id);
  const body = asRecord(await c.req.json<unknown>());
  const sets: string[] = [];
  const values: unknown[] = [];
  if (body.localPart !== undefined) {
    const localPart = normalizeLocalPart(requiredString(body.localPart, "localPart"));
    const validationError = validateLocalPart(localPart);
    if (validationError) throw new ApiError(400, "INVALID_LOCAL_PART", validationError);
    const existing = await c.env.DB.prepare(
      "SELECT id FROM aliases WHERE local_part = ? COLLATE NOCASE AND domain = ? AND id != ?",
    )
      .bind(localPart, alias.domain, id)
      .first<{ id: string }>();
    if (existing) throw new ApiError(409, "ALIAS_ALREADY_EXISTS", "Alias already exists.");
    sets.push("local_part = ?");
    values.push(localPart);
  }
  for (const [field, column] of [
    ["label", "label"],
    ["siteUrl", "site_url"],
    ["siteKey", "site_key"],
    ["note", "note"],
  ] as const) {
    if (body[field] !== undefined) {
      sets.push(`${column} = ?`);
      values.push(optionalString(body[field], field) ?? null);
    }
  }
  if (body.blockedSubjectPatterns !== undefined) {
    sets.push("blocked_subject_patterns = ?");
    values.push(
      JSON.stringify(subjectPatternList(subjectPatternInput(body.blockedSubjectPatterns))),
    );
  }
  if (body.status !== undefined) {
    if (typeof body.status !== "string" || !ALIAS_STATUSES.includes(body.status as AliasStatus))
      throw new ApiError(400, "INVALID_STATUS", "Invalid alias status.");
    sets.push("status = ?", "deleted_at = ?");
    values.push(body.status, body.status === "deleted" ? new Date().toISOString() : null);
  }
  const statements: D1PreparedStatement[] = [];
  if (sets.length) {
    sets.push("updated_at = ?");
    values.push(new Date().toISOString(), id);
    statements.push(
      c.env.DB.prepare(`UPDATE aliases SET ${sets.join(", ")} WHERE id = ?`).bind(...values),
    );
  }
  if (body.destinationIds !== undefined) {
    const ids = stringArray(body.destinationIds, "destinationIds");
    if (!ids.length)
      throw new ApiError(400, "DESTINATION_REQUIRED", "At least one destination is required.");
    await requireVerified(c.env.DB, ids);
    statements.push(
      c.env.DB.prepare("DELETE FROM alias_destinations WHERE alias_id = ?").bind(id),
      ...ids.map((destinationId) =>
        c.env.DB.prepare(
          "INSERT INTO alias_destinations (alias_id, destination_id) VALUES (?, ?)",
        ).bind(id, destinationId),
      ),
    );
  }
  try {
    if (statements.length) await c.env.DB.batch(statements);
  } catch (error) {
    if (isUnique(error)) throw new ApiError(409, "ALIAS_ALREADY_EXISTS", "Alias already exists.");
    throw error;
  }
  return ok(c, await getAlias(c.env.DB, id));
});

aliasRoutes.delete("/aliases/:id/permanent", async (c) => {
  const id = c.req.param("id");
  const alias = await c.env.DB.prepare(
    "SELECT site_key FROM aliases WHERE id = ? AND status = 'deleted'",
  )
    .bind(id)
    .first<{ site_key: string | null }>();
  if (!alias)
    throw new ApiError(
      409,
      "ALIAS_NOT_DELETED",
      "Only deleted aliases can be permanently removed.",
    );
  await c.env.DB.prepare("DELETE FROM aliases WHERE id = ? AND status = 'deleted'").bind(id).run();
  if (alias.site_key) {
    const remaining = await c.env.DB.prepare(
      "SELECT COUNT(*) AS count FROM aliases WHERE site_key = ?",
    )
      .bind(alias.site_key)
      .first<{ count: number }>();
    if (!remaining?.count) {
      await c.env.DB.prepare("DELETE FROM alias_generation_counters WHERE site_key = ?")
        .bind(alias.site_key)
        .run();
    }
  }
  return empty(c);
});
aliasRoutes.delete("/aliases/:id", async (c) => {
  const result = await c.env.DB.prepare(
    "UPDATE aliases SET status = 'deleted', deleted_at = ?, updated_at = ? WHERE id = ?",
  )
    .bind(new Date().toISOString(), new Date().toISOString(), c.req.param("id"))
    .run();
  if (!result.meta.changes) throw new ApiError(404, "ALIAS_NOT_FOUND", "Alias not found.");
  return empty(c);
});

export async function getAlias(db: D1Database, id: string) {
  const row = await db.prepare(`${ALIAS_SELECT} WHERE a.id = ?`).bind(id).first<AliasRow>();
  if (!row) throw new ApiError(404, "ALIAS_NOT_FOUND", "Alias not found.");
  return mapAlias(row);
}

// Resolves the alias domain for creation: an explicit, registered domain, or the
// configured default when omitted. Domain is fixed at creation and immutable.
export async function resolveAliasDomain(db: D1Database, requested: unknown): Promise<string> {
  if (requested === undefined || requested === null) {
    const def = await db
      .prepare("SELECT domain FROM domains WHERE is_default = 1 LIMIT 1")
      .first<{ domain: string }>();
    if (!def) throw new ApiError(409, "NO_DOMAIN", "No email domain is configured.");
    return def.domain;
  }
  const raw = requiredString(requested, "domain");
  const error = validateDomain(raw);
  if (error) throw new ApiError(400, "INVALID_DOMAIN", error);
  const normalized = normalizeDomain(raw);
  const row = await db
    .prepare("SELECT domain FROM domains WHERE domain = ? COLLATE NOCASE")
    .bind(normalized)
    .first<{ domain: string }>();
  if (!row) throw new ApiError(400, "UNKNOWN_DOMAIN", `Domain ${normalized} is not registered.`);
  return row.domain;
}

export async function reserveAliasSequence(
  db: D1Database,
  siteKey: string,
  updatedAt: string,
): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO alias_generation_counters (site_key, next_number, updated_at) VALUES (?, 2, ?) ON CONFLICT(site_key) DO UPDATE SET next_number = alias_generation_counters.next_number + 1, updated_at = excluded.updated_at RETURNING next_number - 1 AS number`,
    )
    .bind(siteKey, updatedAt)
    .first<{ number: number }>();
  if (!row || !Number.isSafeInteger(row.number) || row.number < 1) {
    throw new ApiError(500, "ALIAS_GENERATION_FAILED", "Could not reserve an alias number.");
  }
  return row.number;
}

export type NumberingSite = {
  siteKey: string;
  aliasCount: number;
  nextNumber: number;
  updatedAt: string;
};

export function mergeNumberingSites(
  counters: Array<{ site_key: string; next_number: number; updated_at: string }>,
  aliasCounts: Array<{
    site_key: string;
    alias_count: number;
    latest_alias_updated: string | null;
  }>,
): NumberingSite[] {
  const counterMap = new Map(counters.map((counter) => [counter.site_key, counter]));
  const countMap = new Map(aliasCounts.map((count) => [count.site_key, count]));
  return [...new Set([...counterMap.keys(), ...countMap.keys()])]
    .sort((left, right) => left.localeCompare(right))
    .map((siteKey) => {
      const counter = counterMap.get(siteKey);
      const counts = countMap.get(siteKey);
      return {
        siteKey,
        aliasCount: counts?.alias_count ?? 0,
        nextNumber: counter ? counter.next_number : 1,
        updatedAt: counter?.updated_at ?? counts?.latest_alias_updated ?? new Date().toISOString(),
      };
    });
}

function parseStatuses(value: string): AliasStatus[] {
  const values = [...new Set(value.split(","))].filter((v): v is AliasStatus =>
    ALIAS_STATUSES.includes(v as AliasStatus),
  );
  if (!values.length)
    throw new ApiError(400, "INVALID_STATUS", "At least one valid status is required.");
  return values;
}
function requiredString(value: unknown, field: string) {
  if (typeof value !== "string" || !value.trim())
    throw new ApiError(400, "INVALID_INPUT", `${field} is required.`);
  return value;
}
function numberOr(value: unknown, fallback: number) {
  return value === undefined ? fallback : typeof value === "number" ? value : Number.NaN;
}
function isUnique(error: unknown) {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}
function csvCell(value: unknown) {
  // eslint-disable-next-line @typescript-eslint/no-base-to-string -- DB rows are scalars or null
  const text = value == null ? "" : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}
