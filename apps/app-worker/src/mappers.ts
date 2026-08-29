import type { Alias, DeliveryResult, FailedInboxItem, ReceiveLog } from "@maskly/shared";

export type AliasRow = {
  id: string;
  local_part: string;
  domain: string;
  label: string | null;
  site_url: string | null;
  site_key: string | null;
  note: string | null;
  status: Alias["status"];
  generation_mode: Alias["generationMode"];
  random_length: number | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  last_received_at: string | null;
  receive_count: number;
  blocked_subject_patterns: string;
  destinations_json?: string;
};

export function mapAlias(row: AliasRow): Alias {
  const destinations = parseJson<
    Array<{ id: string; email: string; status: "verified" | "pending" | "unavailable" }>
  >(row.destinations_json, []);
  return {
    id: row.id,
    localPart: row.local_part,
    domain: row.domain,
    fullAddress: `${row.local_part}@${row.domain}`,
    label: row.label,
    siteUrl: row.site_url,
    siteKey: row.site_key,
    note: row.note,
    blockedSubjectPatterns: parseJson<string[]>(row.blocked_subject_patterns, []),
    status: row.status,
    generationMode: row.generation_mode,
    randomLength: row.random_length,
    destinationIds: destinations.map((destination) => destination.id),
    destinations,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    lastReceivedAt: row.last_received_at,
    receiveCount: row.receive_count,
  };
}

export type LogRow = {
  id: string;
  received_at: string;
  alias_id: string | null;
  rcpt_to: string;
  alias_status: ReceiveLog["aliasStatus"];
  route_type: ReceiveLog["routeType"];
  result: ReceiveLog["result"];
  mail_from: string | null;
  header_from: string | null;
  subject: string | null;
  message_id: string | null;
  raw_size: number | null;
  delivery_results: string;
  error_reason: string | null;
};

export function mapLog(row: LogRow): ReceiveLog {
  return {
    id: row.id,
    receivedAt: row.received_at,
    aliasId: row.alias_id,
    rcptTo: row.rcpt_to,
    aliasStatus: row.alias_status,
    currentAliasStatus: null,
    routeType: row.route_type,
    result: row.result,
    mailFrom: row.mail_from,
    headerFrom: row.header_from,
    subject: row.subject,
    messageId: row.message_id,
    rawSize: row.raw_size,
    deliveryResults: parseJson<DeliveryResult[]>(row.delivery_results, []),
    errorReason: row.error_reason,
  };
}

export type FailedRow = {
  id: string;
  receive_log_id: string | null;
  alias_id: string | null;
  received_at: string;
  rcpt_to: string;
  alias_status: FailedInboxItem["aliasStatus"];
  route_type: FailedInboxItem["routeType"];
  mail_from: string | null;
  header_from: string | null;
  subject: string | null;
  message_id: string | null;
  raw_size: number | null;
  failed_destinations: string;
  error_summary: string | null;
  r2_key: string;
  status: FailedInboxItem["status"];
  created_at: string;
  updated_at: string;
};

export function mapFailed(row: FailedRow): FailedInboxItem {
  return {
    id: row.id,
    receiveLogId: row.receive_log_id,
    aliasId: row.alias_id,
    receivedAt: row.received_at,
    rcptTo: row.rcpt_to,
    aliasStatus: row.alias_status,
    routeType: row.route_type,
    mailFrom: row.mail_from,
    headerFrom: row.header_from,
    subject: row.subject,
    messageId: row.message_id,
    rawSize: row.raw_size,
    failedDestinations: parseJson(row.failed_destinations, []),
    errorSummary: row.error_summary,
    r2Key: row.r2_key,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
