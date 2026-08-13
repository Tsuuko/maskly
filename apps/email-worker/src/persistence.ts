import { randomId } from "@maskly/shared/runtime";
import { cleanHeader, decodedHeader, senderFromHeader } from "./headers.js";
import { logError } from "./log.js";
import type { DeliverySummary, MessageMetadata, RoutingDecision } from "./types.js";

type MetadataSource = Pick<ForwardableEmailMessage, "from" | "headers" | "rawSize" | "to">;

export function metadata(
  message: MetadataSource,
  headerFrom: string | null = senderFromHeader(message.headers.get("from")),
): MessageMetadata {
  return {
    receivedAt: new Date().toISOString(),
    rcptTo: message.to.toLowerCase(),
    mailFrom: message.from || null,
    headerFrom,
    subject: decodedHeader(message.headers.get("subject")),
    messageId: cleanHeader(message.headers.get("message-id")),
    rawSize: message.rawSize,
  };
}

export async function saveResult(
  env: { DB: D1Database; FAILED_MAILS: R2Bucket },
  raw: ArrayBuffer | null,
  route: RoutingDecision,
  message: MessageMetadata,
  delivery: DeliverySummary,
): Promise<void> {
  const logId = randomId("log");
  let failedId: string | null = null;
  let r2Key: string | null = null;
  let inboxSaveFailed = false;
  if (delivery.failures.length) {
    if (raw === null) {
      inboxSaveFailed = true;
    } else {
      failedId = randomId("fin");
      const date = new Date(message.receivedAt);
      r2Key = `failed-mails/${date.getUTCFullYear()}/${String(date.getUTCMonth() + 1).padStart(2, "0")}/${String(date.getUTCDate()).padStart(2, "0")}/${failedId}.eml`;
      try {
        await env.FAILED_MAILS.put(r2Key, raw, { httpMetadata: { contentType: "message/rfc822" } });
      } catch (error) {
        inboxSaveFailed = true;
        failedId = null;
        r2Key = null;
        logError("Failed to persist raw MIME", error);
      }
    }
  }
  const reason = inboxSaveFailed
    ? [delivery.errorReason, "FAILED_INBOX_SAVE_FAILED"].filter(Boolean).join(",")
    : delivery.errorReason;
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO receive_logs (id, received_at, alias_id, rcpt_to, alias_status, route_type, result, mail_from, header_from, subject, message_id, raw_size, delivery_results, error_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      logId,
      message.receivedAt,
      route.aliasId,
      message.rcptTo,
      route.aliasStatus,
      route.routeType,
      delivery.result,
      message.mailFrom,
      message.headerFrom,
      message.subject,
      message.messageId,
      message.rawSize,
      JSON.stringify(delivery.results),
      reason,
    ),
  ];
  if (failedId && r2Key && route.routeType !== "reject") {
    statements.push(
      env.DB.prepare(
        `INSERT INTO failed_inbox_items (id, receive_log_id, alias_id, received_at, rcpt_to, alias_status, route_type, mail_from, header_from, subject, message_id, raw_size, failed_destinations, error_summary, r2_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        failedId,
        logId,
        route.aliasId,
        message.receivedAt,
        message.rcptTo,
        route.aliasStatus,
        route.routeType,
        message.mailFrom,
        message.headerFrom,
        message.subject,
        message.messageId,
        message.rawSize,
        JSON.stringify(delivery.failures),
        reason,
        r2Key,
      ),
    );
  }
  if (route.aliasId && route.aliasStatus === "registered")
    statements.push(
      env.DB.prepare(
        "UPDATE aliases SET receive_count = receive_count + 1, last_received_at = ?, updated_at = ? WHERE id = ?",
      ).bind(message.receivedAt, message.receivedAt, route.aliasId),
    );
  try {
    await env.DB.batch(statements);
  } catch (error) {
    logError("D1_WRITE_FAILED after delivery", error);
  }
}

export async function saveRejection(
  db: D1Database,
  route: RoutingDecision,
  values: { rcptTo: string; mailFrom: string | null },
): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO receive_logs (id, received_at, alias_id, rcpt_to, alias_status, route_type, result, mail_from, error_reason) VALUES (?, ?, ?, ?, ?, 'reject', 'rejected', ?, ?)`,
      )
      .bind(
        randomId("log"),
        new Date().toISOString(),
        route.aliasId,
        values.rcptTo,
        route.aliasStatus,
        values.mailFrom,
        route.rejectReason,
      )
      .run();
  } catch (error) {
    logError("D1_WRITE_FAILED while logging rejection", error);
  }
}

export async function saveSenderRejection(
  db: D1Database,
  route: RoutingDecision,
  message: MessageMetadata,
  rejectReason: "SENDER_ADDRESS_BLOCKED" | "SENDER_DOMAIN_BLOCKED" | "SUBJECT_BLOCKED",
): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO receive_logs (id, received_at, alias_id, rcpt_to, alias_status, route_type, result, mail_from, header_from, subject, message_id, raw_size, error_reason) VALUES (?, ?, ?, ?, ?, 'reject', 'rejected', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        randomId("log"),
        message.receivedAt,
        route.aliasId,
        message.rcptTo,
        route.aliasStatus,
        message.mailFrom,
        message.headerFrom,
        message.subject,
        message.messageId,
        message.rawSize,
        rejectReason,
      )
      .run();
  } catch (error) {
    logError("D1_WRITE_FAILED while logging sender rejection", error);
  }
}

export async function saveDomainMismatch(
  db: D1Database,
  values: { rcptTo: string; mailFrom: string | null },
): Promise<void> {
  const route: RoutingDecision = {
    aliasId: null,
    aliasStatus: "unregistered",
    routeType: "reject",
    destinations: [],
    rejectReason: "DOMAIN_MISMATCH",
  };
  await saveRejection(db, route, values);
}
