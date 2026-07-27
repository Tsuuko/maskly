export type D1DatabaseLike = D1Database;

export function json(value: unknown): string {
  return JSON.stringify(value);
}

export function now(): string {
  return new Date().toISOString();
}

export function bindNullable(value: string | number | null | undefined): string | number | null {
  return value ?? null;
}
