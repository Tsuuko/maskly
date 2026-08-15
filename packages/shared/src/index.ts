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

export function validateBlockedSenderAddress(value: string): string | null {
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

export function validateBlockedSenderDomain(value: string): string | null {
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

export function siteKeyFromUrl(url: string): string {
  try {
    const hostname = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return getDomain(hostname) ?? hostname;
  } catch {
    return "";
  }
}

export function siteLabelFromKey(siteKey: string): string {
  return siteKey.split(".")[0] ?? siteKey;
}
