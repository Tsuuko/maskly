import type { AliasLogStatus, DeliveryResult, RouteType } from "@maskly/shared";

export type Env = { DB: D1Database; FAILED_MAILS: R2Bucket };
export type AliasRow = {
  id: string;
  local_part: string;
  status: "active" | "disabled" | "deleted";
};
export type DestinationRow = { id: string; email: string };
export type RejectReason =
  | "INVALID_RECIPIENT"
  | "DOMAIN_NOT_ACCEPTED"
  | "SENDER_ADDRESS_BLOCKED"
  | "SENDER_DOMAIN_BLOCKED"
  | "SUBJECT_BLOCKED"
  | "ALIAS_DISABLED"
  | "CATCH_ALL_NOT_CONFIGURED";

export type RoutingDecision = {
  aliasId: string | null;
  aliasStatus: AliasLogStatus;
  routeType: RouteType;
  destinations: DestinationRow[];
  rejectReason: RejectReason | null;
};
export type MessageMetadata = {
  receivedAt: string;
  rcptTo: string;
  mailFrom: string | null;
  headerFrom: string | null;
  subject: string | null;
  messageId: string | null;
  rawSize: number;
};
export type DeliverySummary = {
  result: "forwarded" | "catch_all_forwarded" | "partial_failed" | "failed";
  results: DeliveryResult[];
  failures: Array<Omit<DeliveryResult, "result">>;
  errorReason: string | null;
};
