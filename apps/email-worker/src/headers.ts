const MAX_HEADER_LENGTH = 2048;
const UTF8_DECODER = new TextDecoder("utf-8");
const DECODER_CACHE_LIMIT = 8;
const DECODER_CACHE = new Map<string, TextDecoder>();

function decoderFor(charset: string): TextDecoder {
  if (charset === "utf-8" || charset === "utf8") return UTF8_DECODER;
  const cached = DECODER_CACHE.get(charset);
  if (cached) return cached;
  const decoder = new TextDecoder(charset);
  if (DECODER_CACHE.size >= DECODER_CACHE_LIMIT) {
    const oldest = DECODER_CACHE.keys().next().value;
    if (oldest !== undefined) DECODER_CACHE.delete(oldest);
  }
  DECODER_CACHE.set(charset, decoder);
  return decoder;
}
const ENCODED_WORD = /=\?([^?]+)\?([bq])\?([^?]*)\?=/gi;
const FROM_TOKEN =
  /"(?:[^"\\]|\\.)*"|<((?:"(?:[^"\\]|\\.)*"|[^"<>])*)>|(?<!\S)=\?[^?]+\?[bq]\?[^?]*\?=(?=\s|<|$)/gi;
const MAILBOX =
  /(?:"(?:[^"\\\r\n]|\\.)*"|[^\s()<>[\]:;@\\,"]+)@(?:[^\s()<>{}[\]:;@\\,"]+|\[[^\]\r\n]+\])/iu;

type EncodedToken = {
  bytes: Uint8Array | null;
  charset: string;
  decoded: string | null;
  end: number;
  raw: string;
  start: number;
  valid: boolean;
};

export function decodedHeader(value: string | null): string | null {
  const cleaned = cleanHeader(value);
  if (!cleaned || !cleaned.includes("=?")) return cleaned;

  const tokens = Array.from(cleaned.matchAll(ENCODED_WORD), (match) => {
    const [raw, charset = "", encoding = "", text = ""] = match;
    const start = match.index;
    try {
      const bytes =
        encoding.toLowerCase() === "b" ? decodeBase64(text) : decodeQuotedPrintable(text);
      return {
        bytes,
        charset: normalizeCharset(charset),
        decoded: null,
        end: start + raw.length,
        raw,
        start,
        valid: false,
      } satisfies EncodedToken;
    } catch {
      return {
        bytes: null,
        charset: "",
        decoded: null,
        end: start + raw.length,
        raw,
        start,
        valid: false,
      } satisfies EncodedToken;
    }
  });
  decodeTokenRuns(cleaned, tokens);

  let result = "";
  let cursor = 0;
  for (const [index, token] of tokens.entries()) {
    const separator = cleaned.slice(cursor, token.start);
    const previous = tokens[index - 1];
    if (!(previous?.valid && token.valid && /^[\t ]*$/.test(separator))) result += separator;
    result += token.valid ? token.decoded : token.raw;
    cursor = token.end;
  }
  return result + cleaned.slice(cursor);
}

export function senderFromHeader(value: string | null): string | null {
  const cleaned = cleanHeader(value);
  if (!cleaned) return null;
  // Only standalone display words are encoded; mailbox text must stay literal.
  const displayMasked = cleaned.includes("=?")
    ? cleaned.replace(FROM_TOKEN, (token) => (token.startsWith("=?") ? " " : token))
    : cleaned;
  const uncommented = withoutComments(displayMasked);
  const tokens = uncommented.matchAll(FROM_TOKEN);
  for (const token of tokens) {
    if (token[1] === undefined) continue;
    const address = token[1].trim();
    const mailbox = address.match(MAILBOX)?.[0];
    if (mailbox === address) return mailbox;
  }
  // Ignore quoted display names, but retain quoted local parts ("foo bar"@host).
  const plain = uncommented.replace(/"(?:[^"\\]|\\.)*"/g, (token, offset: number) =>
    uncommented[offset + token.length] === "@" ? token : " ",
  );
  return plain.match(MAILBOX)?.[0] ?? cleaned;
}

export function cleanHeader(value: string | null): string | null {
  const cleaned = value?.trim().slice(0, MAX_HEADER_LENGTH);
  return cleaned || null;
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function hexNibble(code: number): number {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

function decodeQuotedPrintable(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length);
  let out = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 95) {
      bytes[out++] = 32;
    } else if (code === 61 && i + 2 < value.length) {
      const hi = hexNibble(value.charCodeAt(i + 1));
      const lo = hexNibble(value.charCodeAt(i + 2));
      if (hi >= 0 && lo >= 0) {
        bytes[out++] = (hi << 4) | lo;
        i += 2;
        continue;
      }
      bytes[out++] = code;
    } else {
      bytes[out++] = code;
    }
  }
  return out === bytes.length ? bytes : bytes.subarray(0, out);
}

function decodeTokenRuns(value: string, tokens: EncodedToken[]): void {
  for (let index = 0; index < tokens.length;) {
    const first = tokens[index];
    if (!first?.bytes) {
      index++;
      continue;
    }

    const run = [first];
    let nextIndex = index + 1;
    while (nextIndex < tokens.length) {
      const previous = tokens[nextIndex - 1];
      const next = tokens[nextIndex];
      if (
        !previous ||
        !next?.bytes ||
        next.charset !== first.charset ||
        !/^[\t ]*$/.test(value.slice(previous.end, next.start))
      )
        break;
      run.push(next);
      nextIndex++;
    }

    try {
      let bytes: Uint8Array;
      if (run.length === 1) {
        bytes = first.bytes;
      } else {
        const byteLength = run.reduce((total, token) => total + (token.bytes?.length ?? 0), 0);
        bytes = new Uint8Array(byteLength);
        let offset = 0;
        for (const token of run) {
          if (!token.bytes) continue;
          bytes.set(token.bytes, offset);
          offset += token.bytes.length;
        }
      }
      const decoder = decoderFor(first.charset);
      first.decoded = decoder.decode(bytes);
      first.valid = true;
      for (const token of run.slice(1)) {
        token.decoded = "";
        token.valid = true;
      }
    } catch {
      // Preserve unsupported or malformed encoded words verbatim.
    }
    index = nextIndex;
  }
}

function normalizeCharset(value: string): string {
  const charset = value.trim().split("*", 1)[0]?.toLowerCase() ?? value;
  if (charset === "iso-8859-8-i" || charset === "iso-8859-8-e") return "iso-8859-8";
  return charset;
}

function withoutComments(value: string): string {
  if (!value.includes("(")) return value;
  let result = "";
  let commentDepth = 0;
  let domainLiteral = false;
  let escaped = false;
  let quoted = false;
  for (const character of value) {
    if (escaped) {
      if (!commentDepth) result += character;
      escaped = false;
      continue;
    }
    if (character === "\\") {
      if (!commentDepth) result += character;
      escaped = true;
      continue;
    }
    if (!commentDepth && character === '"') {
      quoted = !quoted;
      result += character;
      continue;
    }
    if (!commentDepth && !quoted && character === "[") {
      domainLiteral = true;
      result += character;
      continue;
    }
    if (!commentDepth && !quoted && character === "]") {
      domainLiteral = false;
      result += character;
      continue;
    }
    if (!quoted && !domainLiteral && character === "(") {
      commentDepth++;
      continue;
    }
    if (!quoted && !domainLiteral && commentDepth && character === ")") {
      commentDepth--;
      continue;
    }
    if (!commentDepth) result += character;
  }
  return result;
}
