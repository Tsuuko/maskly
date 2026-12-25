const RANDOM_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
export const RANDOM_LETTERS = "abcdefghijklmnopqrstuvwxyz";

export function randomString(length: number, alphabet: string = RANDOM_ALPHABET): string {
  if (!alphabet.length) return "";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let result = "";
  for (const byte of bytes) result += alphabet[byte % alphabet.length];
  return result;
}

export function randomId(prefix: "dst" | "als" | "log" | "fin" | "dom"): string {
  return `${prefix}_${randomString(12)}`;
}

export function parseJsonArray(value: string | null | undefined): string[] {
  if (!value || value === "[]") return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === "string") ? parsed : [];
  } catch {
    return [];
  }
}

const NEEDS_WHITESPACE_NORMALIZATION = /  |[^\S ]/;

export function normalizeSubjectPattern(value: string): string {
  const lowered = value.trim().toLowerCase();
  return NEEDS_WHITESPACE_NORMALIZATION.test(lowered)
    ? lowered.replace(/[\s\u3000]+/g, " ")
    : lowered;
}

const LOCAL_PART_PATTERN = /^[a-z0-9](?:[a-z0-9+._-]*[a-z0-9])?$/;

export function normalizeLocalPart(value: string): string {
  return value.trim().toLowerCase();
}

export function validateLocalPart(value: string): string | null {
  const normalized = normalizeLocalPart(value);
  if (!normalized) return "Alias local part is required.";
  if (normalized.length > 64) return "Alias local part must be 64 characters or fewer.";
  if (!LOCAL_PART_PATTERN.test(normalized)) return "Alias contains unsupported characters.";
  if (normalized.includes("..")) return "Alias cannot contain consecutive dots.";
  return null;
}
