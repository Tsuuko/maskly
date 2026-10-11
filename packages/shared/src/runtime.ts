const RANDOM_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
export const RANDOM_LETTERS = "abcdefghijklmnopqrstuvwxyz";

export function randomString(length: number, alphabet: string = RANDOM_ALPHABET): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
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

export function normalizeSubjectPattern(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .trim()
    .toLowerCase()
    .replace(/[\s\u3000]+/g, " ");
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
