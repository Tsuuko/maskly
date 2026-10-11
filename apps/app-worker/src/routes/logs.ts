import {
  ALIAS_STATUSES_FOR_LOG,
  LOG_RESULTS,
  normalizeDomain,
  normalizeLocalPart,
  normalizeSubjectPattern,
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
  positiveInt,
} from "../http.js";
import { type LogRow, mapLog } from "../mappers.js";
import type { AppBindings } from "../types.js";
export const logRoutes = new Hono<AppBindings>();

type LogCursor = { receivedAt: string; id: string };

function isValidLogCursor(cursor: LogCursor) {
  const date = new Date(cursor.receivedAt);
  return (
    cursor.receivedAt.length <= 64 &&
    !Number.isNaN(date.valueOf()) &&
    date.toISOString() === cursor.receivedAt &&
    /^[A-Za-z0-9_-]{1,128}$/.test(cursor.id)
  );
}

function encodeLogCursor(row: Pick<LogRow, "received_at" | "id">) {
  return btoa(JSON.stringify({ receivedAt: row.received_at, id: row.id }))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function decodeLogCursor(value: string | null): LogCursor | null | undefined {
  if (value === null) return null;
  try {
    const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const decoded: unknown = JSON.parse(atob(padded));
    if (
      !decoded ||
      typeof decoded !== "object" ||
      typeof (decoded as { receivedAt?: unknown }).receivedAt !== "string" ||
      typeof (decoded as { id?: unknown }).id !== "string" ||
      !(decoded as { receivedAt: string }).receivedAt ||
      !(decoded as { id: string }).id
    ) {
      return undefined;
    }
    const cursor = {
      receivedAt: (decoded as { receivedAt: string }).receivedAt,
      id: (decoded as { id: string }).id,
    };
    return isValidLogCursor(cursor) ? cursor : undefined;
  } catch {
    return undefined;
  }
}

logRoutes.get("/logs", async (c) => {
  let url: URL;
  try {
    url = new URL(c.req.url);
  } catch {
    throw new ApiError(400, "INVALID_URL", "Request URL is invalid.");
  }
  const limit = positiveInt(url.searchParams.get("limit"), 50, 1, 100);
  const cursor = decodeLogCursor(url.searchParams.get("cursor"));
  if (cursor === undefined) throw new ApiError(400, "INVALID_CURSOR", "cursor is invalid.");
  const clauses: string[] = [];
  const bindings: unknown[] = [];
  const q = url.searchParams.get("q")?.trim();
  if (q) {
    clauses.push(
      "(instr(lower(rcpt_to), lower(?)) > 0 OR instr(lower(mail_from), lower(?)) > 0 OR instr(lower(header_from), lower(?)) > 0 OR instr(lower(subject), lower(?)) > 0 OR instr(subject_search, ?) > 0)",
    );
    bindings.push(...Array(4).fill(q), normalizeSubjectPattern(q) || null);
  }
  addListFilter(url, "result", "result", LOG_RESULTS, clauses, bindings);
  addListFilter(url, "alias_status", "alias_status", ALIAS_STATUSES_FOR_LOG, clauses, bindings);
  addListFilter(url, "route_type", "route_type", ROUTE_TYPES, clauses, bindings);
  addDateFilter(url, "from", "received_at >= ?", clauses, bindings);
  addDateFilter(url, "to", "received_at <= ?", clauses, bindings);
  if (cursor) {
    clauses.push("(received_at < ? OR (received_at = ? AND id < ?))");
    bindings.push(cursor.receivedAt, cursor.receivedAt, cursor.id);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = await c.env.DB.prepare(
    `SELECT * FROM receive_logs ${where} ORDER BY received_at DESC, id DESC LIMIT ?`,
  )
    .bind(...bindings, limit + 1)
    .all<LogRow>();
  const hasNext = rows.results.length > limit;
  const pageRows = hasNext ? rows.results.slice(0, limit) : rows.results;
  const logs = pageRows.map(mapLog);
  // Attach each address's current alias status (display-only; the create/block
  // actions hide when the address already has a live alias). The historical
  // alias_status stays untouched.
  const keys = [...new Set(logs.map((log) => log.rcptTo.toLowerCase()))];
  if (keys.length) {
    const addresses = keys
      .map(parseAddress)
      .filter((address): address is { localPart: string; domain: string } => address !== null);
    const currentRows: Array<{ status: string; local_part: string; domain: string }> = [];
    // D1 allows at most 100 bound parameters; each address uses two.
    for (let index = 0; index < addresses.length; index += 40) {
      const batch = addresses.slice(index, index + 40);
      const conditions = batch
        .map(() => "(local_part = ? COLLATE NOCASE AND domain = ? COLLATE NOCASE)")
        .join(" OR ");
      const current = await c.env.DB.prepare(
        `SELECT status, local_part, domain FROM aliases WHERE ${conditions}`,
      )
        .bind(...batch.flatMap(({ localPart, domain }) => [localPart, domain]))
        .all<{ status: string; local_part: string; domain: string }>();
      currentRows.push(...current.results);
    }
    const statuses = new Map(
      currentRows.map((row) => [`${row.local_part}@${row.domain}`.toLowerCase(), row.status]),
    );
    for (const log of logs) {
      const status = statuses.get(log.rcptTo.toLowerCase());
      log.currentAliasStatus =
        status === "active" || status === "disabled" || status === "deleted" ? status : null;
    }
  }
  const lastRow = pageRows.at(-1);
  return ok(c, {
    items: logs,
    nextCursor: hasNext && lastRow ? encodeLogCursor(lastRow) : null,
  });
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
