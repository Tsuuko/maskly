import type { Context } from "hono";
import type { AppBindings, Page } from "./types.js";

export class ApiError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 500,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function ok<T>(c: Context<AppBindings>, data: T, status: 200 | 201 = 200) {
  return c.json({ data, error: null }, status);
}

export function empty(c: Context<AppBindings>) {
  return c.body(null, 204);
}

export function fail(c: Context<AppBindings>, error: ApiError) {
  return c.json({ data: null, error: { code: error.code, message: error.message } }, error.status);
}

export function pageParams(url: URL): { page: number; limit: number; offset: number } {
  const page = positiveInt(url.searchParams.get("page"), 1, 1, 1_000_000);
  const limit = positiveInt(url.searchParams.get("limit"), 50, 1, 100);
  return { page, limit, offset: (page - 1) * limit };
}

export function paged<T>(items: T[], page: number, limit: number, total: number): Page<T> {
  return { items, page, limit, total, totalPages: Math.ceil(total / limit) };
}

export function positiveInt(value: string | null, fallback: number, min: number, max: number) {
  if (value === null) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

export function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(400, "INVALID_BODY", "Request body must be a JSON object.");
  }
  return value as Record<string, unknown>;
}

export function optionalString(value: unknown, field: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string") {
    throw new ApiError(400, "INVALID_INPUT", `${field} must be a string or null.`);
  }
  return value.trim();
}

export function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new ApiError(400, "INVALID_INPUT", `${field} must be an array of strings.`);
  }
  return [...new Set(value)];
}

export function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(",");
}

export function addListFilter<T extends string>(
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
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function addDateFilter(
  url: URL,
  parameter: "from" | "to",
  column: string,
  clauses: string[],
  bindings: unknown[],
) {
  const value = url.searchParams.get(parameter);
  if (!value) return;
  const dateOnly = DATE_ONLY_PATTERN.test(value);
  const date = new Date(dateOnly ? `${value}T00:00:00.000Z` : value);
  if (Number.isNaN(date.valueOf())) return;
  if (parameter === "from") {
    clauses.push(`${column} >= ?`);
    bindings.push(date.toISOString());
    return;
  }
  if (dateOnly) {
    // A date-only upper bound includes the whole day.
    clauses.push(`${column} < ?`);
    bindings.push(new Date(date.valueOf() + 24 * 60 * 60 * 1000).toISOString());
    return;
  }
  clauses.push(`${column} <= ?`);
  bindings.push(date.toISOString());
}

export function isUniqueConstraintError(error: unknown) {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}
