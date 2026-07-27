import {
  ALIAS_STATUSES_FOR_LOG,
  type AliasLogStatus,
  LOG_RESULTS,
  type LogResult,
  ROUTE_TYPES,
  type RouteType,
} from "@maskly/shared";
import { Hono } from "hono";
import { ok, paged, pageParams, placeholders } from "../http.js";
import { type LogRow, mapLog } from "../mappers.js";
import type { AppBindings } from "../types.js";

export const logRoutes = new Hono<AppBindings>();

logRoutes.get("/logs", async (c) => {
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
  return ok(c, paged(rows.results.map(mapLog), page, limit, count?.count ?? 0));
});

function addListFilter<T extends string>(
  url: URL,
  parameter: string,
  column: string,
  allowed: readonly T[],
  clauses: string[],
  bindings: unknown[],
) {
  const value = url.searchParams.get(parameter);
  if (!value) return;
  const selected = value.split(",").filter((item): item is T => allowed.includes(item as T));
  if (!selected.length) return;
  clauses.push(`${column} IN (${placeholders(selected.length)})`);
  bindings.push(...selected);
}

function addDateFilter(
  url: URL,
  parameter: string,
  clause: string,
  clauses: string[],
  bindings: unknown[],
) {
  const value = url.searchParams.get(parameter);
  if (!value) return;
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return;
  clauses.push(clause);
  bindings.push(date.toISOString());
}

type _Used = AliasLogStatus | LogResult | RouteType;
