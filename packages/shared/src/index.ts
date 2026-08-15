import { getDomain } from "tldts";
import { normalizeSubjectPattern, RANDOM_LETTERS, randomString } from "./runtime.js";

export { normalizeSubjectPattern, parseJsonArray, randomId, randomString } from "./runtime.js";

export const GENERATION_MODES = ["site_random", "random", "manual"] as const;
export type GenerationMode = (typeof GENERATION_MODES)[number];

export const ALIAS_STATUSES = ["active", "disabled", "deleted"] as const;
export type AliasStatus = (typeof ALIAS_STATUSES)[number];

export const DESTINATION_STATUSES = ["verified", "pending", "unavailable"] as const;
export type DestinationStatus = (typeof DESTINATION_STATUSES)[number];

export const LOG_RESULTS = [
  "forwarded",
  "catch_all_forwarded",
  "partial_failed",
  "failed",
  "rejected",
] as const;
export type LogResult = (typeof LOG_RESULTS)[number];

export const ROUTE_TYPES = ["alias", "catch_all", "reject"] as const;
export type RouteType = (typeof ROUTE_TYPES)[number];

export const ALIAS_STATUSES_FOR_LOG = [
  "registered",
  "unregistered",
  "disabled",
  "deleted",
] as const;
export type AliasLogStatus = (typeof ALIAS_STATUSES_FOR_LOG)[number];

export const MAX_BLOCKED_SENDERS_PER_TYPE = 1_000;

export type Destination = {
  id: string;
  cloudflareAddressId: string | null;
  email: string;
  status: DestinationStatus;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
};

export type Alias = {
  id: string;
  localPart: string;
  domain: string;
  fullAddress: string;
  label: string | null;
  siteUrl: string | null;
  siteKey: string | null;
  note: string | null;
  blockedSubjectPatterns: string[];
  status: AliasStatus;
  generationMode: GenerationMode;
  randomLength: number | null;
  destinationIds: string[];
  destinations: Pick<Destination, "id" | "email" | "status">[];
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  lastReceivedAt: string | null;
  receiveCount: number;
};

export type DeliveryResult = {
  destinationId: string;
  email: string;
  result: "forwarded" | "failed";
  errorCode: string | null;
  errorMessage: string | null;
};

export type ReceiveLog = {
  id: string;
  receivedAt: string;
  aliasId: string | null;
  rcptTo: string;
  aliasStatus: AliasLogStatus;
  routeType: RouteType;
  result: LogResult;
  mailFrom: string | null;
  headerFrom: string | null;
  subject: string | null;
  messageId: string | null;
  rawSize: number | null;
  deliveryResults: DeliveryResult[];
  errorReason: string | null;
};

export type FailedInboxItem = {
  id: string;
  receiveLogId: string | null;
  aliasId: string | null;
  receivedAt: string;
  rcptTo: string;
  aliasStatus: Exclude<AliasLogStatus, "unregistered"> | "unregistered";
  routeType: Exclude<RouteType, "reject">;
  mailFrom: string | null;
  headerFrom: string | null;
  subject: string | null;
  messageId: string | null;
  rawSize: number | null;
  failedDestinations: Omit<DeliveryResult, "result">[];
  errorSummary: string | null;
  r2Key: string;
  status: "unread" | "read" | "archived";
  createdAt: string;
  updatedAt: string;
};

export type Domain = {
  id: string;
  domain: string;
  isDefault: boolean;
  verified: boolean;
  createdAt: string;
  updatedAt: string;
};

export type Settings = {
  domains: Domain[];
  emailWorkerMetricsUrl: string;
  defaultDestinationId: string | null;
  catchAllDestinationIds: string[];
  defaultGenerationMode: GenerationMode;
  defaultSiteRandomLength: number;
  defaultRandomLength: number;
  defaultIncrementalPrefix: boolean;
  blockedSenderAddresses: string[];
  blockedSenderDomains: string[];
  blockedSubjectPatterns: string[];
  lastDestinationSyncAt: string | null;
  destinations: Pick<Destination, "id" | "email" | "status">[];
};

export type ApiResponse<T> = {
  data: T | null;
  error: { code: string; message: string } | null;
};

export type NumberingSite = {
  siteKey: string;
  aliasCount: number;
  nextNumber: number;
  updatedAt: string;
};

export type BlockingSettings = {
  blockedSenderAddresses: string[];
  blockedSenderDomains: string[];
  blockedSubjectPatterns: string[];
};

export type FailedInboxDetail = FailedInboxItem & {
  body: {
    text: string | null;
    html: string | null;
    hasExternalImages: boolean;
    attachments: Array<{
      index: number;
      filename: string;
      mimeType: string;
      size: number;
      disposition: "attachment" | "inline" | null;
      related: boolean;
    }>;
    headers: Array<{ key: string; value: string }>;
  };
};

const LOCAL_PART_PATTERN = /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/;
const BLOCKED_SENDER_LOCAL_PART_PATTERN =
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i;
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

export function validateRandomLength(value: number): string | null {
  if (!Number.isInteger(value) || value < 4 || value > 32) {
    return "Random length must be an integer between 4 and 32.";
  }
  return null;
}

export function normalizeSiteName(value: string): string {
  return normalizeLocalPart(value).replace(/[^a-z0-9]+/g, "-");
}

export function siteGenerationKey(siteKey?: string, siteName?: string): string {
  const normalizedSiteKey = normalizeLocalPart(siteKey ?? "");
  return normalizedSiteKey || normalizeSiteName(siteName ?? "");
}

const DOMAIN_PATTERN =
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export function normalizeDomain(value: string): string {
  return value.trim().toLowerCase();
}

export function validateDomain(value: string): string | null {
  const normalized = normalizeDomain(value);
  if (!normalized) return "Domain is required.";
  if (normalized.includes("@")) return "Domain must not contain '@'.";
  if (!DOMAIN_PATTERN.test(normalized)) return `Invalid domain: ${normalized}`;
  return null;
}

export function normalizeBlockedSenderAddress(value: string): string {
  return value.trim().toLowerCase();
}

export async function validateBlockedSenderAddress(value: string): Promise<string | null> {
  const normalized = normalizeBlockedSenderAddress(value);
  if (!normalized) return "Blocked sender address is required.";
  if (normalized.length > 320) return "Blocked sender address must be 320 characters or fewer.";
  if (/\s/.test(normalized)) return "Blocked sender address cannot contain whitespace.";
  const separator = normalized.indexOf("@");
  if (separator <= 0 || separator !== normalized.lastIndexOf("@")) {
    return "Blocked sender address must be a complete email address.";
  }
  const localPart = normalized.slice(0, separator);
  if (localPart.length > 64 || !BLOCKED_SENDER_LOCAL_PART_PATTERN.test(localPart)) {
    return "Blocked sender address has an invalid local part.";
  }
  return validateBlockedSenderDomain(normalized.slice(separator + 1));
}

export function normalizeBlockedSenderDomain(value: string): string {
  return value.trim().toLowerCase().replace(/^@/, "").replace(/\.$/, "");
}

export async function validateBlockedSenderDomain(value: string): Promise<string | null> {
  const { getDomain } = await import("tldts");
  const normalized = normalizeBlockedSenderDomain(value);
  if (!normalized) return "Blocked sender domain is required.";
  if (normalized.length > 253) return "Blocked sender domain must be 253 characters or fewer.";
  if (/\s|@/.test(normalized) || !getDomain(normalized)) {
    return "Blocked sender domain must be a registrable domain or one of its subdomains.";
  }
  return null;
}

export function validateSubjectPattern(value: string): string | null {
  const normalized = normalizeSubjectPattern(value);
  if (!normalized) return "Subject pattern is required.";
  if (normalized.length > 256) return "Subject pattern must be 256 characters or fewer.";
  return null;
}

export function generateLocalPart(
  mode: Exclude<GenerationMode, "manual">,
  options: { siteName?: string; randomLength: number; sequence?: number },
): string {
  const lengthError = validateRandomLength(options.randomLength);
  if (lengthError) throw new Error(lengthError);
  if (mode === "random") return randomString(options.randomLength);

  const siteName = normalizeSiteName(options.siteName ?? "");
  if (!siteName) throw new Error("Site name is required for site_random aliases.");
  if (options.sequence !== undefined) {
    if (!Number.isSafeInteger(options.sequence) || options.sequence < 1) {
      throw new Error("Incremental alias number must be a positive integer.");
    }
    const sequence = String(options.sequence);
    const tailLength = options.randomLength - sequence.length;
    if (tailLength < 0) {
      throw new Error("Incremental alias number exceeds the configured random length.");
    }
    return `${siteName}-${sequence}${randomString(tailLength)}`;
  }
  // Keep the first character a letter so unnumbered aliases can't be mistaken
  // for numbered ones.
  return `${siteName}-${randomString(1, RANDOM_LETTERS)}${randomString(options.randomLength - 1)}`;
}

/** Synchronous, tldts-backed site key extraction. Server-side callers use this
 * directly; the web app uses the async siteKeyFromUrl below so the tldts data
 * table stays out of the initial bundle. */
export function siteKeyFromUrlSync(url: string): string {
  try {
    const hostname = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return getDomain(hostname) ?? hostname;
  } catch {
    return "";
  }
}

/** Lazily imports tldts so its public-suffix data only loads when a client
 * actually derives a site key from a URL. */
export async function siteKeyFromUrl(url: string): Promise<string> {
  const { getDomain: get } = await import("tldts");
  try {
    const hostname = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return get(hostname) ?? hostname;
  } catch {
    return "";
  }
}

export function siteLabelFromKey(siteKey: string): string {
  return siteKey.split(".")[0] ?? siteKey;
}

export type AliasCreationError = { status: 400 | 409; code: string; message: string };

export type AliasCreationInput = {
  mode: GenerationMode;
  destinationIds: string[];
  randomLength: number | null;
  siteUrl: string | null;
  siteKey: string | null;
  siteName: string | undefined;
  sequenceKey: string | null;
  incrementalPrefix: boolean | undefined;
  blockedSubjectPatterns: string[];
  label: string | null;
  note: string | null;
  localPart: string | undefined;
};

/** Shared request validation for alias creation. Used by the app worker routes
 * and the web MSW mocks so both reject the same input the same way. IO-bound
 * checks (verified destinations, settings defaults, domain registry) stay with
 * the caller. */
export function validateAliasCreation(
  body: Record<string, unknown>,
  resolveSiteKey: (url: string) => string = siteKeyFromUrlSync,
): { error: AliasCreationError } | { input: AliasCreationInput } {
  const err = (status: 400 | 409, code: string, message: string) => ({
    error: { status, code, message },
  });

  if (
    typeof body.generationMode !== "string" ||
    !GENERATION_MODES.includes(body.generationMode as GenerationMode)
  )
    return err(400, "INVALID_GENERATION_MODE", "Invalid generation mode.");
  const mode = body.generationMode as GenerationMode;

  if (
    !Array.isArray(body.destinationIds) ||
    !body.destinationIds.every((item) => typeof item === "string")
  )
    return err(400, "INVALID_INPUT", "destinationIds must be an array of strings.");
  const destinationIds = [...new Set(body.destinationIds)];
  if (!destinationIds.length)
    return err(400, "DESTINATION_REQUIRED", "At least one destination is required.");

  const text: Partial<Record<"label" | "siteUrl" | "siteKey" | "note", string | null>> = {};
  for (const name of ["label", "siteUrl", "siteKey", "note"] as const) {
    const value = body[name];
    if (value === undefined) continue;
    if (value === null || value === "") text[name] = null;
    else if (typeof value !== "string")
      return err(400, "INVALID_INPUT", `${name} must be a string or null.`);
    else text[name] = value.trim();
  }

  const randomLength =
    mode === "manual" ? null : (body.randomLength ?? (mode === "site_random" ? 6 : 12));
  if (
    randomLength !== null &&
    (typeof randomLength !== "number" || validateRandomLength(randomLength))
  )
    return err(400, "INVALID_RANDOM_LENGTH", "Random length must be between 4 and 32.");

  const siteUrl = text.siteUrl ?? null;
  const siteKey = text.siteKey ?? (siteUrl ? resolveSiteKey(siteUrl) : null);
  const siteName = typeof body.siteName === "string" ? body.siteName : undefined;
  if (mode === "site_random" && !siteName?.trim())
    return err(400, "INVALID_LOCAL_PART", "Site name is required for site_random aliases.");
  if (body.incrementalPrefix !== undefined && typeof body.incrementalPrefix !== "boolean")
    return err(400, "INVALID_INPUT", "incrementalPrefix must be a boolean.");
  const sequenceKey =
    mode === "site_random" ? siteGenerationKey(siteKey ?? undefined, siteName) : null;
  if (mode === "site_random" && !sequenceKey)
    return err(400, "INVALID_LOCAL_PART", "Site name is required for site_random aliases.");

  const rawPatterns = body.blockedSubjectPatterns === undefined ? [] : body.blockedSubjectPatterns;
  if (!Array.isArray(rawPatterns) || !rawPatterns.every((item) => typeof item === "string"))
    return err(400, "INVALID_INPUT", "blockedSubjectPatterns must be an array of strings.");
  if (rawPatterns.length > MAX_BLOCKED_SENDERS_PER_TYPE)
    return err(
      400,
      "TOO_MANY_BLOCKED_SENDERS",
      `At most ${MAX_BLOCKED_SENDERS_PER_TYPE} subject patterns are allowed.`,
    );
  const blockedSubjectPatterns = [...new Set(rawPatterns)]
    .map(normalizeSubjectPattern)
    .filter(Boolean);
  if (blockedSubjectPatterns.length > MAX_BLOCKED_SENDERS_PER_TYPE)
    return err(
      400,
      "TOO_MANY_BLOCKED_SENDERS",
      `At most ${MAX_BLOCKED_SENDERS_PER_TYPE} subject patterns are allowed.`,
    );
  for (const value of blockedSubjectPatterns) {
    const error = validateSubjectPattern(value);
    if (error) return err(400, "INVALID_BLOCKED_SUBJECT", `${value}: ${error}`);
  }
  blockedSubjectPatterns.sort();

  const localPart = typeof body.localPart === "string" ? body.localPart : undefined;
  if (mode === "manual" && !localPart?.trim())
    return err(400, "INVALID_INPUT", "localPart is required.");

  return {
    input: {
      mode,
      destinationIds,
      randomLength,
      siteUrl,
      siteKey,
      siteName,
      sequenceKey,
      incrementalPrefix: body.incrementalPrefix as boolean | undefined,
      blockedSubjectPatterns,
      label: text.label ?? null,
      note: text.note ?? null,
      localPart,
    },
  };
}

/** Maps a generateLocalPart/normalizeLocalPart failure to the API error shape
 * both the worker and the mocks return. */
export function aliasLocalPartError(error: unknown): AliasCreationError {
  const message = error instanceof Error ? error.message : "Invalid alias.";
  if (message.includes("exceeds the configured random length"))
    return { status: 409, code: "ALIAS_GENERATION_FAILED", message };
  return { status: 400, code: "INVALID_LOCAL_PART", message };
}
