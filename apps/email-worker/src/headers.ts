const MAX_HEADER_LENGTH = 2048;
const ENCODED_WORD = /=\?([^?]+)\?([bq])\?([^?]*)\?=/gi;

export function decodedHeader(value: string | null): string | null {
  const cleaned = cleanHeader(value);
  if (!cleaned) return null;
  const joined = cleaned.replace(/(\?=)[\t ]+(=\?)/g, "$1$2");
  return joined.replace(ENCODED_WORD, (word, charset: string, encoding: string, text: string) => {
    try {
      const bytes =
        encoding.toLowerCase() === "b" ? decodeBase64(text) : decodeQuotedPrintable(text);
      return new TextDecoder(charset).decode(bytes);
    } catch {
      return word;
    }
  });
}

export function senderFromHeader(value: string | null): string | null {
  const decoded = decodedHeader(value);
  if (!decoded) return null;
  const angleAddress = decoded.match(/<\s*([^<>\s]+@[^<>\s]+)\s*>/);
  if (angleAddress?.[1]) return angleAddress[1];
  const plainAddress = decoded.match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+/i);
  return plainAddress?.[0] ?? decoded;
}

export function cleanHeader(value: string | null): string | null {
  const cleaned = value?.trim().slice(0, MAX_HEADER_LENGTH);
  return cleaned || null;
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function decodeQuotedPrintable(value: string): Uint8Array {
  const decoded = value
    .replaceAll("_", " ")
    .replace(/=([0-9a-f]{2})/gi, (_match, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    );
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}
