import { normalizeSubjectPattern, parseJsonArray } from "@maskly/shared/runtime";
import { subjectSearchText } from "@maskly/shared/subject";
import type { AliasRow, DestinationRow, RejectReason, RoutingDecision } from "./types.js";

export type SenderBlockSettings = {
  blockedSenderAddresses: string[];
  blockedSenderDomains: string[];
};

type RoutingContextRow = {
  id: string | null;
  local_part: string | null;
  status: AliasRow["status"] | null;
  catch_all_destination_ids: string;
  blocked_sender_addresses: string;
  blocked_sender_domains: string;
  blocked_subject_patterns: string;
  all_blocked_subject_patterns: string;
  alias_blocked_subject_patterns: string | null;
};

export function parseRecipient(address: string): { localPart: string; domain: string } | null {
  const normalized = address.trim().toLowerCase();
  const separator = normalized.lastIndexOf("@");
  if (separator <= 0 || separator === normalized.length - 1) return null;
  return { localPart: normalized.slice(0, separator), domain: normalized.slice(separator + 1) };
}

export function blockedSenderReason(
  senders: Array<string | null | undefined>,
  settings: SenderBlockSettings,
): "SENDER_ADDRESS_BLOCKED" | "SENDER_DOMAIN_BLOCKED" | null {
  if (!settings.blockedSenderAddresses.length && !settings.blockedSenderDomains.length) return null;
  const addresses = new Set(settings.blockedSenderAddresses.map((value) => value.toLowerCase()));
  const domains = new Set(settings.blockedSenderDomains.map((value) => value.toLowerCase()));
  for (const sender of senders) {
    const normalized = sender?.trim().toLowerCase();
    if (!normalized) continue;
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

export async function decideRoute(
  db: D1Database,
  localPart: string,
  domain: string,
  senders: Array<string | null | undefined> = [],
  readSubject: () => string | null = () => null,
  searchSubject: (subject: string) => string = subjectSearchText,
): Promise<RoutingDecision> {
  const context = await db
    .prepare(
      `SELECT EXISTS(SELECT 1 FROM domains WHERE domain = ? COLLATE NOCASE) AS domain_accepted, a.id, a.local_part, a.status, a.blocked_subject_patterns AS alias_blocked_subject_patterns, s.catch_all_destination_ids, s.blocked_sender_addresses, s.blocked_sender_domains, s.blocked_subject_patterns, s.all_blocked_subject_patterns FROM settings s LEFT JOIN aliases a ON a.local_part = ? COLLATE NOCASE AND a.domain = ? COLLATE NOCASE WHERE s.id = 1`,
    )
    .bind(domain, localPart, domain)
    .first<RoutingContextRow & { domain_accepted: 0 | 1 }>();
  if (!context) throw new Error("Settings row is missing.");
  if (!context.domain_accepted) return rejected(null, "unregistered", "DOMAIN_NOT_ACCEPTED");
  const alias =
    context.id && context.local_part && context.status
      ? { id: context.id, local_part: context.local_part, status: context.status }
      : null;
  const senderRejectReason = blockedSenderReason(senders, {
    blockedSenderAddresses: parseJsonArray(context.blocked_sender_addresses),
    blockedSenderDomains: parseJsonArray(context.blocked_sender_domains),
  });
  if (senderRejectReason) {
    const aliasStatus =
      alias?.status === "active" ? "registered" : (alias?.status ?? "unregistered");
    return rejected(alias?.id ?? null, aliasStatus, senderRejectReason);
  }
  if (alias?.status === "disabled") return rejected(alias.id, "disabled", "ALIAS_DISABLED");
  const allPatterns = parseJsonArray(context.all_blocked_subject_patterns);
  if (allPatterns.length && subjectBlocked(readSubject(), allPatterns, searchSubject)) {
    const aliasStatus =
      alias?.status === "active" ? "registered" : (alias?.status ?? "unregistered");
    return rejected(alias?.id ?? null, aliasStatus, "SUBJECT_BLOCKED");
  }
  if (alias?.status === "active") {
    const aliasPatterns = parseJsonArray(context.alias_blocked_subject_patterns);
    if (aliasPatterns.length && subjectBlocked(readSubject(), aliasPatterns, searchSubject)) {
      return rejected(alias.id, "registered", "SUBJECT_BLOCKED");
    }
    const destinations = await db
      .prepare(
        `SELECT d.id, d.email FROM alias_destinations ad JOIN destinations d ON d.id = ad.destination_id WHERE ad.alias_id = ? AND d.status = 'verified' ORDER BY d.email`,
      )
      .bind(alias.id)
      .all<DestinationRow>();
    return {
      aliasId: alias.id,
      aliasStatus: "registered",
      routeType: "alias",
      destinations: destinations.results,
      rejectReason: null,
    };
  }
  const aliasStatus = alias?.status === "deleted" ? "deleted" : "unregistered";
  if (
    subjectBlocked(readSubject(), parseJsonArray(context.blocked_subject_patterns), searchSubject)
  ) {
    return rejected(alias?.id ?? null, aliasStatus, "SUBJECT_BLOCKED");
  }
  return catchAllRoute(
    db,
    alias?.id ?? null,
    aliasStatus,
    parseJsonArray(context.catch_all_destination_ids),
  );
}

function subjectBlocked(
  subject: string | null,
  patterns: string[],
  searchSubject: (subject: string) => string,
): boolean {
  if (!subject || !patterns.length) return false;
  const searchable = searchSubject(subject);
  return patterns.some((pattern) => {
    const normalized = normalizeSubjectPattern(pattern);
    return Boolean(normalized) && searchable.includes(normalized);
  });
}

async function catchAllRoute(
  db: D1Database,
  aliasId: string | null,
  aliasStatus: "deleted" | "unregistered",
  ids: string[],
): Promise<RoutingDecision> {
  if (!ids.length) return rejected(aliasId, aliasStatus, "CATCH_ALL_NOT_CONFIGURED");
  const placeholders = ids.map(() => "?").join(",");
  const destinations = await db
    .prepare(
      `SELECT id, email FROM destinations WHERE status = 'verified' AND id IN (${placeholders}) ORDER BY email`,
    )
    .bind(...ids)
    .all<DestinationRow>();
  return {
    aliasId,
    aliasStatus,
    routeType: "catch_all",
    destinations: destinations.results,
    rejectReason: null,
  };
}

function rejected(
  aliasId: string | null,
  aliasStatus: RoutingDecision["aliasStatus"],
  rejectReason: RejectReason,
): RoutingDecision {
  return { aliasId, aliasStatus, routeType: "reject", destinations: [], rejectReason };
}
