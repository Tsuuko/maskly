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
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === "string") ? parsed : [];
  } catch {
    return [];
  }
}

export function normalizeSubjectPattern(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s\u3000]+/g, " ");
}
