import {
  ALIAS_STATUSES_FOR_LOG,
  LOG_RESULTS,
  normalizeDomain,
  normalizeLocalPart,
  randomId,
  ROUTE_TYPES,
  validateDomain,
  validateLocalPart,
} from "@maskly/shared";
import { Hono } from "hono";
import {
  ApiError,
  asRecord,
  addDateFilter,
  addListFilter,
  empty,
  ok,
  paged,
  pageParams,
} from "../http.js";
import { type LogRow, mapLog } from "../mappers.js";
import type { AppBindings } from "../types.js";
export const logRoutes = new Hono<AppBindings>();

logRoutes.get("/logs", async (c) => {
  // pi-lens-ignore: ast-grep:unchecked-throwing-call
  const url = new URL(c.req.url);
  const { page, limit, offset } = pageParams(url);
  const clauses: string[] = [];
  const bindings: unknown[] = [];
  const q = url.searchParams.get("q")?.trim();
  if (q) {
    clauses.push("(rcpt_to LIKE ? OR mail_from LIKE ? OR header_from LIKE ? OR subject LIKE ?)");
    bindings.push(...Array(4).fill(`%${q}%`));
  }
  addListFilter(url, "result", "result", LOG_RESULTS, clauses, bindings);
  addListFilter(url, "alias_status", "alias_status", ALIAS_STATUSES_FOR_LOG, clauses, bindings);
  addListFilter(url, "route_type", "route_type", ROUTE_TYPES, clauses, bindings);
  addDateFilter(url, "from", "received_at >= ?", clauses, bindings);
  addDateFilter(url, "to", "received_at <= ?", clauses, bindings);
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const [rows, count] = await Promise.all([
    c.env.DB.prepare(
      `SELECT * FROM receive_logs ${where} ORDER BY received_at DESC LIMIT ? OFFSET ?`,
    )
      .bind(...bindings, limit, offset)
      .all<LogRow>(),
    c.env.DB.prepare(`SELECT COUNT(*) AS count FROM receive_logs ${where}`)
      .bind(...bindings)
      .first<{ count: number }>(),
  ]);
  const logs = rows.results.map(mapLog);
  // Attach each address's current alias status (display-only; the create/block
  // actions hide when the address already has a live alias). The historical
  // alias_status stays untouched.
  const keys = [...new Set(logs.map((log) => log.rcptTo.toLowerCase()))];
  if (keys.length) {
    const addresses = keys
      .map(parseAddress)
      .filter((address): address is { localPart: string; domain: string } => address !== null);
    const conditions = addresses
      .map(() => "(local_part = ? COLLATE NOCASE AND domain = ? COLLATE NOCASE)")
      .join(" OR ");
    const current = addresses.length
      ? await c.env.DB.prepare(`SELECT status, local_part, domain FROM aliases WHERE ${conditions}`)
          .bind(...addresses.flatMap(({ localPart, domain }) => [localPart, domain]))
          .all<{ status: string; local_part: string; domain: string }>()
      : { results: [] };
    const statuses = new Map(
      current.results.map((row) => [`${row.local_part}@${row.domain}`.toLowerCase(), row.status]),
    );
    for (const log of logs) {
      const status = statuses.get(log.rcptTo.toLowerCase());
      log.currentAliasStatus =
        status === "active" || status === "disabled" || status === "deleted" ? status : null;
    }
  }
  return ok(c, paged(logs, page, limit, count?.count ?? 0));
});

/** Block a received recipient: register the address as a disabled alias so the
 * email worker rejects future mail to it. Deleted is reserved for removal with
 * regeneration protection, so a previously deleted address is promoted to
 * disabled instead; an already disabled address is idempotent 204. */
logRoutes.post("/logs/blocked-recipient", async (c) => {
  const body = asRecord(await c.req.json<unknown>());
  if (typeof body.rcptTo !== "string" || !body.rcptTo.trim()) {
    throw new ApiError(400, "INVALID_INPUT", "rcptTo is required.");
  }
  const normalized = body.rcptTo.trim().toLowerCase();
  const separator = normalized.lastIndexOf("@");
  if (separator <= 0 || separator === normalized.length - 1) {
    throw new ApiError(400, "INVALID_INPUT", "rcptTo must be a complete email address.");
  }
  const localPart = normalizeLocalPart(normalized.slice(0, separator));
  const domain = normalizeDomain(normalized.slice(separator + 1));
  const localPartError = validateLocalPart(localPart);
  if (localPartError) throw new ApiError(400, "INVALID_INPUT", localPartError);
  const domainError = validateDomain(domain);
  if (domainError) throw new ApiError(400, "INVALID_INPUT", domainError);
  const known = await c.env.DB.prepare("SELECT domain FROM domains WHERE domain = ? COLLATE NOCASE")
    .bind(domain)
    .first<{ domain: string }>();
  if (!known)
    throw new ApiError(409, "DOMAIN_NOT_ACCEPTED", "Domain is not an accepted email domain.");
  const existing = await c.env.DB.prepare(
    "SELECT id, status FROM aliases WHERE local_part = ? COLLATE NOCASE AND domain = ? COLLATE NOCASE",
  )
    .bind(localPart, domain)
    .first<{ id: string; status: string }>();
  if (existing) {
    if (existing.status === "disabled") return empty(c);
    if (existing.status !== "deleted") {
      throw new ApiError(
        409,
        "ALIAS_ACTIVE",
        "This address is a live alias; manage it on the Aliases page.",
      );
    }
    const now = new Date().toISOString();
    await c.env.DB.prepare(
      "UPDATE aliases SET status = 'disabled', deleted_at = NULL, updated_at = ? WHERE id = ?",
    )
      .bind(now, existing.id)
      .run();
    return empty(c);
  }
  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `INSERT INTO aliases (id, local_part, domain, status, generation_mode, created_at, updated_at) VALUES (?, ?, ?, 'disabled', 'manual', ?, ?)`,
  )
    .bind(randomId("als"), localPart, domain, now, now)
    .run()
    .catch((error: unknown) => {
      // A concurrent insert between the existence check and here hits the
      // (local_part, domain) unique index; surface it as 409 like POST /aliases.
      if (isUnique(error)) throw new ApiError(409, "ALIAS_ALREADY_EXISTS", "Alias already exists.");
      throw error;
    });
  return empty(c);
});
function parseAddress(value: string): { localPart: string; domain: string } | null {
  const separator = value.lastIndexOf("@");
  if (separator <= 0 || separator === value.length - 1) return null;
  return { localPart: value.slice(0, separator), domain: value.slice(separator + 1) };
}

function isUnique(error: unknown) {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}
