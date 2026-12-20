import {
  ALIAS_STATUSES,
  type AliasStatus,
  type NumberingSite,
  aliasLocalPartError,
  generateLocalPart,
  normalizeDomain,
  normalizeLocalPart,
  randomId,
  validateAliasCreation,
  validateDomain,
  validateLocalPart,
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
  isUniqueConstraintError,
} from "../http.js";
import { type AliasRow, mapAlias } from "../mappers.js";
import type { AppBindings } from "../types.js";
import { requireVerified } from "./settings.js";
import { subjectPatternInput, subjectPatternList } from "./blocking.js";
import { siteKeyFromUrlSync } from "@maskly/shared/site-key";

// Route handlers wrap DB-level functions (createAlias/updateAlias/softDeleteAlias)
// so the extension routes can share them without an internal HTTP hop.
const jsonResponse = (data: unknown, status: 200 | 201 = 200) =>
  Response.json({ data, error: null }, { status });
const noContent = () => new Response(null, { status: 204 });

const ALIAS_SELECT = `SELECT a.*, COALESCE((SELECT json_group_array(json_object('id', d.id, 'email', d.email, 'status', d.status)) FROM alias_destinations ad JOIN destinations d ON d.id = ad.destination_id WHERE ad.alias_id = a.id), '[]') AS destinations_json FROM aliases a`;
export const aliasSelect = () => ALIAS_SELECT;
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
  const url = requestUrl(c);
  const { page, limit, offset } = pageParams(url);
  const clauses: string[] = [];
  const bindings: unknown[] = [];
  const statuses = parseStatuses(url.searchParams.get("status") ?? "active");
  clauses.push(`a.status IN (${placeholders(statuses.length)})`);
  bindings.push(...statuses);
  const q = url.searchParams.get("q")?.trim();
  if (q) {
    clauses.push(
      `(instr(lower(a.local_part), lower(?)) > 0 OR instr(lower(a.label), lower(?)) > 0 OR instr(lower(a.site_url), lower(?)) > 0 OR instr(lower(a.note), lower(?)) > 0 OR EXISTS (SELECT 1 FROM alias_destinations ax JOIN destinations dx ON dx.id = ax.destination_id WHERE ax.alias_id = a.id AND instr(lower(dx.email), lower(?)) > 0))`,
    );
    bindings.push(...Array(5).fill(q));
  }
  const localPart = url.searchParams.get("local_part")?.trim().toLowerCase();
  if (localPart) {
    clauses.push("instr(lower(a.local_part), ?) > 0");
    bindings.push(localPart);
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

aliasRoutes.post("/aliases", async (c) =>
  createAlias(c.env.DB, asRecord(await c.req.json<unknown>())),
);

export async function createAlias(db: D1Database, body: Record<string, unknown>) {
  const validated = validateAliasCreation(body, siteKeyFromUrlSync);
  if ("error" in validated) {
    const { status, code, message } = validated.error;
    throw new ApiError(status, code, message);
  }
  const input = validated.input;
  await requireVerified(db, input.destinationIds);
  let incrementalPrefix = false;
  if (input.mode === "site_random") {
    if (typeof input.incrementalPrefix === "boolean") {
      incrementalPrefix = input.incrementalPrefix;
    } else {
      const settings = await db
        .prepare("SELECT default_incremental_prefix FROM settings WHERE id = 1")
        .first<{ default_incremental_prefix: number }>();
      if (!settings) throw new ApiError(500, "SETTINGS_MISSING", "Settings row is missing.");
      incrementalPrefix = settings.default_incremental_prefix === 1;
    }
  }
  const domain = await resolveAliasDomain(db, body.domain);
  for (let attempt = 0; attempt < (input.mode === "manual" ? 1 : 10); attempt++) {
    const sequence =
      input.sequenceKey && incrementalPrefix
        ? await reserveAliasSequence(db, input.sequenceKey, new Date().toISOString())
        : undefined;
    const releaseSequence = async () => {
      if (sequence === undefined || !input.sequenceKey) return;
      try {
        await releaseAliasSequence(db, input.sequenceKey, sequence);
      } catch (error) {
        console.error("Failed to release alias sequence", error);
      }
    };
    let localPart: string;
    try {
      localPart =
        input.mode === "manual"
          ? normalizeLocalPart(input.localPart ?? "")
          : generateLocalPart(input.mode, {
              ...(input.siteName !== undefined ? { siteName: input.siteName } : {}),
              randomLength: input.randomLength ?? 12,
              ...(sequence !== undefined ? { sequence } : {}),
            });
    } catch (error) {
      await releaseSequence();
      const failure = aliasLocalPartError(error);
      throw new ApiError(failure.status, failure.code, failure.message);
    }
    const validationError = validateLocalPart(localPart);
    if (validationError) {
      await releaseSequence();
      throw new ApiError(400, "INVALID_LOCAL_PART", validationError);
    }
    const id = randomId("als");
    const now = new Date().toISOString();
    try {
      await db.batch([
        db
          .prepare(
            `INSERT INTO aliases (id, local_part, domain, label, site_url, site_key, note, generation_mode, random_length, blocked_subject_patterns, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            id,
            localPart,
            domain,
            input.label,
            input.siteUrl,
            input.siteKey ?? (incrementalPrefix ? input.sequenceKey : null),
            input.note,
            input.mode,
            input.randomLength,
            JSON.stringify(input.blockedSubjectPatterns),
            now,
            now,
          ),
        ...input.destinationIds.map((destinationId) =>
          db
            .prepare("INSERT INTO alias_destinations (alias_id, destination_id) VALUES (?, ?)")
            .bind(id, destinationId),
        ),
      ]);
    } catch (error) {
      if (!isUniqueConstraintError(error)) {
        await releaseSequence();
        throw error;
      }
      // Keep the reserved number on a collision so the retry moves to the next
      // one (a full-length sequence leaves no random tail to vary).
      if (input.mode === "manual" || attempt === 9)
        throw new ApiError(409, "ALIAS_ALREADY_EXISTS", "Alias already exists.");
      continue;
    }
    return jsonResponse(await getAlias(db, id), 201);
  }
}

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
  const url = requestUrl(c);
  const { page, limit, offset } = pageParams(url);
  const search = url.searchParams.get("q")?.trim().toLocaleLowerCase() ?? "";
  const sites = mergeNumberingSites(counters.results, aliasCounts.results).filter((site) =>
    site.siteKey.toLocaleLowerCase().includes(search),
  );
  return ok(c, paged(sites.slice(offset, offset + limit), page, limit, sites.length));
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

aliasRoutes.get("/aliases/:id", async (c) => ok(c, await getAlias(c.env.DB, c.req.param("id"))));

aliasRoutes.patch("/aliases/:id", async (c) =>
  updateAlias(c.env.DB, c.req.param("id"), asRecord(await c.req.json<unknown>())),
);

export async function updateAlias(db: D1Database, id: string, body: Record<string, unknown>) {
  const alias = await getAlias(db, id);
  const sets: string[] = [];
  const values: unknown[] = [];
  if (body.localPart !== undefined) {
    const localPart = normalizeLocalPart(requiredString(body.localPart, "localPart"));
    const validationError = validateLocalPart(localPart);
    if (validationError) throw new ApiError(400, "INVALID_LOCAL_PART", validationError);
    const existing = await db
      .prepare(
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
  const destinationIds =
    body.destinationIds === undefined
      ? alias.destinationIds
      : stringArray(body.destinationIds, "destinationIds");
  if ((body.status === "active" || body.destinationIds !== undefined) && !destinationIds.length)
    throw new ApiError(400, "DESTINATION_REQUIRED", "At least one destination is required.");
  if (
    body.status === "active" &&
    body.destinationIds === undefined &&
    !alias.destinations.some((destination) => destination.status === "verified")
  )
    throw new ApiError(
      400,
      "DESTINATION_NOT_VERIFIED",
      "At least one verified destination is required.",
    );
  const statements: D1PreparedStatement[] = [];
  if (sets.length || body.destinationIds !== undefined) {
    sets.push("updated_at = ?");
    values.push(new Date().toISOString(), id);
    statements.push(
      db.prepare(`UPDATE aliases SET ${sets.join(", ")} WHERE id = ?`).bind(...values),
    );
  }
  if (body.destinationIds !== undefined) {
    await requireVerified(db, destinationIds);
    statements.push(
      db.prepare("DELETE FROM alias_destinations WHERE alias_id = ?").bind(id),
      ...destinationIds.map((destinationId) =>
        db
          .prepare("INSERT INTO alias_destinations (alias_id, destination_id) VALUES (?, ?)")
          .bind(id, destinationId),
      ),
    );
  }
  try {
    if (statements.length) await db.batch(statements);
  } catch (error) {
    if (isUniqueConstraintError(error))
      throw new ApiError(409, "ALIAS_ALREADY_EXISTS", "Alias already exists.");
    throw error;
  }
  return jsonResponse(await getAlias(db, id));
}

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
aliasRoutes.delete("/aliases/:id", async (c) => softDeleteAlias(c.env.DB, c.req.param("id")));

export async function softDeleteAlias(db: D1Database, id: string) {
  const result = await db
    .prepare("UPDATE aliases SET status = 'deleted', deleted_at = ?, updated_at = ? WHERE id = ?")
    .bind(new Date().toISOString(), new Date().toISOString(), id)
    .run();
  if (!result.meta.changes) throw new ApiError(404, "ALIAS_NOT_FOUND", "Alias not found.");
  return noContent();
}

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

// Gives back a number reserved by reserveAliasSequence when the alias was not
// created. The guarded update leaves the counter alone if another creation
// already reserved after us.
export async function releaseAliasSequence(
  db: D1Database,
  siteKey: string,
  sequence: number,
): Promise<void> {
  await db.batch([
    db
      .prepare(
        "UPDATE alias_generation_counters SET next_number = next_number - 1 WHERE site_key = ? AND next_number = ?",
      )
      .bind(siteKey, sequence + 1),
    db
      .prepare(
        "DELETE FROM alias_generation_counters WHERE site_key = ? AND next_number = 1 AND NOT EXISTS (SELECT 1 FROM aliases WHERE site_key = ?)",
      )
      .bind(siteKey, siteKey),
  ]);
}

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
    .map((siteKey) => {
      const counter = counterMap.get(siteKey);
      const counts = countMap.get(siteKey);
      return {
        siteKey,
        aliasCount: counts?.alias_count ?? 0,
        nextNumber: counter ? counter.next_number : 1,
        updatedAt: counter?.updated_at ?? counts?.latest_alias_updated ?? "",
      };
    })
    .sort(compareNumberingSites);
}

function compareNumberingSites(left: NumberingSite, right: NumberingSite): number {
  return right.aliasCount - left.aliasCount || left.siteKey.localeCompare(right.siteKey);
}
function requestUrl(c: { req: { url: string } }): URL {
  try {
    return new URL(c.req.url);
  } catch {
    throw new ApiError(400, "INVALID_QUERY", "Invalid request URL.");
  }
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
function csvCell(value: unknown) {
  // eslint-disable-next-line @typescript-eslint/no-base-to-string -- DB rows are scalars or null
  const text = value == null ? "" : String(value);
  // Keep spreadsheet apps from treating a cell as a formula.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replaceAll('"', '""')}"`;
}
