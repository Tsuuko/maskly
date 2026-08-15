import { ALIAS_STATUSES_FOR_LOG, LOG_RESULTS, ROUTE_TYPES } from "@maskly/shared";
import { Hono } from "hono";
import { addDateFilter, addListFilter, ok, paged, pageParams } from "../http.js";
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
