import { normalizeSubjectPattern, parseJsonArray } from "@maskly/shared/runtime";
import type { AliasRow, DestinationRow, RejectReason, RoutingDecision } from "./types.js";

export type SenderBlockSettings = {
  blockedSenderAddresses: string[];
  blockedSenderDomains: string[];
};

type RoutingContextRow = {
  domain_accepted: 0 | 1;
  id: string | null;
  local_part: string | null;
  status: AliasRow["status"] | null;
  catch_all_configured: 0 | 1;
  blocked_sender_addresses: string | null;
  blocked_sender_domains: string | null;
  blocked_subject_patterns: string | null;
  all_blocked_subject_patterns: string | null;
  alias_blocked_subject_patterns: string | null;
  destinations_json: string | null;
};

const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_LIST: readonly string[] = [];
const ALIAS_PATTERN_CACHE_LIMIT = 64;

function memoSlot<T>(empty: T, parse: (raw: string) => T) {
  let lastRaw: string | null = null;
  let lastValue = empty;
  return (raw: string | null | undefined): T => {
    if (!raw || raw === "[]") return empty;
    if (lastRaw === raw) return lastValue;
    lastValue = parse(raw);
    lastRaw = raw;
    return lastValue;
  };
}

function parseNormalizedSubjectPatterns(raw: string): readonly string[] {
  const list = parseJsonArray(raw);
  if (!list.length) return EMPTY_LIST;
  const normalized: string[] = [];
  for (const pattern of list) {
    const value = normalizeSubjectPattern(pattern);
    if (value) normalized.push(value);
  }
  return normalized;
}

const cachedSenderAddresses = memoSlot<ReadonlySet<string>>(EMPTY_SET, (raw) => {
  const list = parseJsonArray(raw);
  return list.length ? new Set(list.map((value) => value.toLowerCase())) : EMPTY_SET;
});
const cachedSenderDomains = memoSlot<ReadonlySet<string>>(EMPTY_SET, (raw) => {
  const list = parseJsonArray(raw);
  return list.length ? new Set(list.map((value) => value.toLowerCase())) : EMPTY_SET;
});
const cachedAllSubjectPatterns = memoSlot<readonly string[]>(
  EMPTY_LIST,
  parseNormalizedSubjectPatterns,
);
const cachedCatchAllSubjectPatterns = memoSlot<readonly string[]>(
  EMPTY_LIST,
  parseNormalizedSubjectPatterns,
);
const aliasPatternCache = new Map<string, readonly string[]>();

function cachedAliasSubjectPatterns(raw: string | null | undefined): readonly string[] {
  if (!raw || raw === "[]") return EMPTY_LIST;
  const hit = aliasPatternCache.get(raw);
  if (hit) return hit;
  const value = parseNormalizedSubjectPatterns(raw);
  if (aliasPatternCache.size >= ALIAS_PATTERN_CACHE_LIMIT) {
    const oldest = aliasPatternCache.keys().next().value;
    if (oldest !== undefined) aliasPatternCache.delete(oldest);
  }
  aliasPatternCache.set(raw, value);
  return value;
}

export function parseRecipient(address: string): { localPart: string; domain: string } | null {
  const normalized = address.trim().toLowerCase();
  const separator = normalized.lastIndexOf("@");
  if (separator <= 0 || separator === normalized.length - 1) return null;
  return { localPart: normalized.slice(0, separator), domain: normalized.slice(separator + 1) };
}

function blockedSenderReasonSets(
  senders: Array<string | null | undefined>,
  addresses: ReadonlySet<string>,
  domains: ReadonlySet<string>,
): "SENDER_ADDRESS_BLOCKED" | "SENDER_DOMAIN_BLOCKED" | null {
  if (!addresses.size && !domains.size) return null;
  let previous: string | undefined;
  for (const sender of senders) {
    const normalized = sender?.trim().toLowerCase();
    if (!normalized || normalized === previous) continue;
    previous = normalized;
    if (addresses.has(normalized)) return "SENDER_ADDRESS_BLOCKED";
    const parsed = parseRecipient(normalized);
    if (!parsed) continue;
    let candidate = parsed.domain;
    while (candidate.includes(".")) {
      if (domains.has(candidate)) return "SENDER_DOMAIN_BLOCKED";
      candidate = candidate.slice(candidate.indexOf(".") + 1);
    }
  }
  return null;
}

export function blockedSenderReason(
  senders: Array<string | null | undefined>,
  settings: SenderBlockSettings,
): "SENDER_ADDRESS_BLOCKED" | "SENDER_DOMAIN_BLOCKED" | null {
  if (!settings.blockedSenderAddresses.length && !settings.blockedSenderDomains.length) return null;
  const addresses = new Set(settings.blockedSenderAddresses.map((value) => value.toLowerCase()));
  const domains = new Set(settings.blockedSenderDomains.map((value) => value.toLowerCase()));
  return blockedSenderReasonSets(senders, addresses, domains);
}

export async function decideRoute(
  db: D1Database,
  localPart: string,
  domain: string,
  senders: Array<string | null | undefined> = [],
  readSubject: () => string | null = () => null,
): Promise<RoutingDecision> {
  const context = await db
    .prepare(
      `SELECT
        dom.domain IS NOT NULL AS domain_accepted,
        a.id,
        a.local_part,
        a.status,
        CASE WHEN dom.domain IS NOT NULL AND a.status = 'active' THEN a.blocked_subject_patterns END AS alias_blocked_subject_patterns,
        CASE WHEN dom.domain IS NOT NULL AND COALESCE(a.status, '') NOT IN ('active', 'disabled') AND json_type(s.catch_all_destination_ids) = 'array' AND json_array_length(s.catch_all_destination_ids) > 0 THEN 1 ELSE 0 END AS catch_all_configured,
        CASE WHEN dom.domain IS NOT NULL THEN s.blocked_sender_addresses END AS blocked_sender_addresses,
        CASE WHEN dom.domain IS NOT NULL THEN s.blocked_sender_domains END AS blocked_sender_domains,
        CASE WHEN dom.domain IS NOT NULL AND COALESCE(a.status, '') NOT IN ('active', 'disabled') THEN s.blocked_subject_patterns END AS blocked_subject_patterns,
        CASE WHEN dom.domain IS NOT NULL AND COALESCE(a.status, '') != 'disabled' THEN s.all_blocked_subject_patterns END AS all_blocked_subject_patterns,
        CASE
          WHEN dom.domain IS NULL OR a.status = 'disabled' THEN NULL
          WHEN a.status = 'active' THEN (
            SELECT json_group_array(json_object('id', d.id, 'email', d.email))
            FROM alias_destinations ad
            JOIN destinations d ON d.id = ad.destination_id
            WHERE ad.alias_id = a.id AND d.status = 'verified'
          )
          WHEN json_type(s.catch_all_destination_ids) = 'array' AND json_array_length(s.catch_all_destination_ids) > 0 THEN (
            SELECT json_group_array(json_object('id', d.id, 'email', d.email))
            FROM destinations d
            WHERE d.status = 'verified' AND d.id IN (SELECT value FROM json_each(s.catch_all_destination_ids))
          )
          ELSE NULL
        END AS destinations_json
      FROM settings s
      LEFT JOIN domains dom ON dom.domain = ? COLLATE NOCASE
      LEFT JOIN aliases a ON a.local_part = ? COLLATE NOCASE AND a.domain = ? COLLATE NOCASE
      WHERE s.id = 1`,
    )
    .bind(domain, localPart, domain)
    .first<RoutingContextRow>();
  if (!context) throw new Error("Settings row is missing.");
  if (!context.domain_accepted) return rejected(null, "unregistered", "DOMAIN_NOT_ACCEPTED");
  const alias =
    context.id && context.local_part && context.status
      ? { id: context.id, local_part: context.local_part, status: context.status }
      : null;
  const senderRejectReason = blockedSenderReasonSets(
    senders,
    cachedSenderAddresses(context.blocked_sender_addresses),
    cachedSenderDomains(context.blocked_sender_domains),
  );
  if (senderRejectReason) {
    const aliasStatus =
      alias?.status === "active" ? "registered" : (alias?.status ?? "unregistered");
    return rejected(alias?.id ?? null, aliasStatus, senderRejectReason);
  }
  if (alias?.status === "disabled") return rejected(alias.id, "disabled", "ALIAS_DISABLED");
  let normalizedSubject: string | null | undefined;
  const getNormalizedSubject = (): string | null => {
    if (normalizedSubject !== undefined) return normalizedSubject;
    const rawSubject = readSubject();
    normalizedSubject = rawSubject ? normalizeSubjectPattern(rawSubject) : null;
    return normalizedSubject;
  };
  const allPatterns = cachedAllSubjectPatterns(context.all_blocked_subject_patterns);
  if (allPatterns.length && normalizedSubjectBlocked(getNormalizedSubject(), allPatterns)) {
    const aliasStatus =
      alias?.status === "active" ? "registered" : (alias?.status ?? "unregistered");
    return rejected(alias?.id ?? null, aliasStatus, "SUBJECT_BLOCKED");
  }
  if (alias?.status === "active") {
    const aliasPatterns = cachedAliasSubjectPatterns(context.alias_blocked_subject_patterns);
    if (aliasPatterns.length && normalizedSubjectBlocked(getNormalizedSubject(), aliasPatterns)) {
      return rejected(alias.id, "registered", "SUBJECT_BLOCKED");
    }
    return {
      aliasId: alias.id,
      aliasStatus: "registered",
      routeType: "alias",
      destinations: parseDestinations(context.destinations_json),
      rejectReason: null,
    };
  }
  const aliasStatus = alias?.status === "deleted" ? "deleted" : "unregistered";
  const catchAllPatterns = cachedCatchAllSubjectPatterns(context.blocked_subject_patterns);
  if (
    catchAllPatterns.length &&
    normalizedSubjectBlocked(getNormalizedSubject(), catchAllPatterns)
  ) {
    return rejected(alias?.id ?? null, aliasStatus, "SUBJECT_BLOCKED");
  }
  if (!context.catch_all_configured) {
    return rejected(alias?.id ?? null, aliasStatus, "CATCH_ALL_NOT_CONFIGURED");
  }
  return {
    aliasId: alias?.id ?? null,
    aliasStatus,
    routeType: "catch_all",
    destinations: parseDestinations(context.destinations_json),
    rejectReason: null,
  };
}

function normalizedSubjectBlocked(
  normalizedSubject: string | null,
  patterns: readonly string[],
): boolean {
  if (!normalizedSubject || !patterns.length) return false;
  for (const pattern of patterns) {
    if (normalizedSubject.includes(pattern)) return true;
  }
  return false;
}

function parseDestinations(raw: string | null | undefined): DestinationRow[] {
  if (!raw || raw === "[]") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const rows: DestinationRow[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as DestinationRow).id === "string" &&
        typeof (item as DestinationRow).email === "string"
      ) {
        rows.push({ id: (item as DestinationRow).id, email: (item as DestinationRow).email });
      }
    }
    if (rows.length > 1) {
      rows.sort((a, b) => (a.email < b.email ? -1 : a.email > b.email ? 1 : 0));
    }
    return rows;
  } catch {
    return [];
  }
}

function rejected(
  aliasId: string | null,
  aliasStatus: RoutingDecision["aliasStatus"],
  rejectReason: RejectReason,
): RoutingDecision {
  return { aliasId, aliasStatus, routeType: "reject", destinations: [], rejectReason };
}
