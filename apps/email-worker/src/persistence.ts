import { randomId } from "@maskly/shared/runtime";
import { subjectSearchText } from "@maskly/shared/subject";
import { cleanHeader, decodedHeader, senderFromHeader } from "./headers.js";
import { logError } from "./log.js";
import type { DeliverySummary, MessageMetadata, RoutingDecision } from "./types.js";

type MetadataSource = Pick<ForwardableEmailMessage, "from" | "headers" | "rawSize" | "to">;

export function metadata(
  message: MetadataSource,
  headerFrom: string | null = senderFromHeader(message.headers.get("from")),
  subject: string | null = decodedHeader(message.headers.get("subject")),
): MessageMetadata {
  return {
    receivedAt: new Date().toISOString(),
    rcptTo: message.to.toLowerCase(),
    mailFrom: message.from || null,
    headerFrom,
    subject,
    messageId: cleanHeader(message.headers.get("message-id")),
    rawSize: message.rawSize,
  };
}

// Single source of truth for receive_logs INSERTs. Every rejection path and
// the delivery result share this builder, so adding a column touches one place.
// Missing metadata uses the same NULL / empty-array defaults as the schema.
function receiveLogStatement(
  db: D1Database,
  row: {
    id: string;
    receivedAt: string;
    aliasId: string | null;
    rcptTo: string;
    aliasStatus: RoutingDecision["aliasStatus"];
    routeType: string;
    result: string;
    mailFrom: string | null;
    headerFrom?: string | null;
    subject?: string | null;
    messageId?: string | null;
    rawSize?: number | null;
    deliveryResults?: string | null;
    errorReason: string | null;
  },
  searchSubject: (subject: string) => string = subjectSearchText,
): D1PreparedStatement {
  return db
    .prepare(
      "INSERT INTO receive_logs (id, received_at, alias_id, rcpt_to, alias_status, route_type, result, mail_from, header_from, subject, message_id, raw_size, delivery_results, error_reason, subject_search) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      row.id,
      row.receivedAt,
      row.aliasId,
      row.rcptTo,
      row.aliasStatus,
      row.routeType,
      row.result,
      row.mailFrom,
      row.headerFrom ?? null,
      row.subject ?? null,
      row.messageId ?? null,
      row.rawSize ?? null,
      row.deliveryResults === undefined ? "[]" : row.deliveryResults,
      row.errorReason,
      row.subject ? searchSubject(row.subject) : null,
    );
}
export async function saveResult(
  env: { DB: D1Database; FAILED_MAILS: R2Bucket },
  raw: ReadableStream<Uint8Array> | null,
  route: RoutingDecision,
  message: MessageMetadata,
  delivery: DeliverySummary,
  searchSubject: (subject: string) => string = subjectSearchText,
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
        if (raw.locked) throw new Error("Raw MIME stream is already locked");
        // R2 requires a known length. rawSize supplies it without buffering MIME.
        const fixed = new FixedLengthStream(message.rawSize);
        const abort = new AbortController();
        const pipe = raw.pipeTo(fixed.writable, { signal: abort.signal });
        const key = r2Key;
        const upload = Promise.resolve().then(async () => {
          const stored = await env.FAILED_MAILS.put(key, fixed.readable, {
            httpMetadata: { contentType: "message/rfc822" },
          });
          if (stored === null) throw new Error("R2 did not store raw MIME");
        });
        try {
          await Promise.all([upload, pipe]);
        } catch (error) {
          // An early R2 failure must also stop the producer. Await both sides so
          // stream/length failures cannot escape as unhandled promises.
          abort.abort(error);
          await fixed.readable.cancel(error).catch(() => undefined);
          await Promise.allSettled([upload, pipe]);
          await raw.cancel(error).catch(() => undefined);
          throw error;
        }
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
    receiveLogStatement(
      env.DB,
      {
        id: logId,
        receivedAt: message.receivedAt,
        aliasId: route.aliasId,
        rcptTo: message.rcptTo,
        aliasStatus: route.aliasStatus,
        routeType: route.routeType,
        result: delivery.result,
        mailFrom: message.mailFrom,
        headerFrom: message.headerFrom,
        subject: message.subject,
        messageId: message.messageId,
        rawSize: message.rawSize,
        deliveryResults: JSON.stringify(delivery.results),
        errorReason: reason,
      },
      searchSubject,
    ),
  ];
  if (failedId && r2Key && route.routeType !== "reject") {
    statements.push(
      env.DB.prepare(
        `INSERT INTO failed_inbox_items (id, receive_log_id, alias_id, received_at, rcpt_to, alias_status, route_type, mail_from, header_from, subject, message_id, raw_size, failed_destinations, error_summary, r2_key, subject_search) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        message.subject ? searchSubject(message.subject) : null,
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
    if (r2Key && failedId) {
      // Keep the only durable body. A sidecar makes it recoverable without D1;
      // do not replay forwards (or a possibly committed D1 batch).
      const recoveryKey = `${r2Key}.recovery.json`;
      try {
        const stored = await env.FAILED_MAILS.put(
          recoveryKey,
          JSON.stringify({ version: 1, logId, failedId, r2Key, route, message, delivery }),
          { httpMetadata: { contentType: "application/json" } },
        );
        if (stored === null) throw new Error("R2 did not store recovery metadata");
      } catch (recoveryError) {
        logError(`FAILED_INBOX_RECOVERY_FAILED: ${r2Key}`, recoveryError);
        throw recoveryError;
      }
      logError(`FAILED_INBOX_RECOVERY_REQUIRED: ${recoveryKey}`, error);
      if (delivery.result === "failed") throw error;
      return;
    }
    if (delivery.failures.length) throw error;
    // All forwards succeeded: a logging failure must not trigger duplicate mail.
  }
  // Includes partial failures: prioritise preservation over silent acceptance.
  // Upstream redelivery is possible, but this Worker never retries a forward.
  if (inboxSaveFailed) throw new Error("FAILED_INBOX_SAVE_FAILED");
}

export async function saveRejection(
  db: D1Database,
  route: RoutingDecision,
  values: { rcptTo: string; mailFrom: string | null },
): Promise<void> {
  try {
    await receiveLogStatement(db, {
      id: randomId("log"),
      receivedAt: new Date().toISOString(),
      aliasId: route.aliasId,
      rcptTo: values.rcptTo,
      aliasStatus: route.aliasStatus,
      routeType: "reject",
      result: "rejected",
      mailFrom: values.mailFrom,
      errorReason: route.rejectReason,
    }).run();
  } catch (error) {
    logError("D1_WRITE_FAILED while logging rejection", error);
  }
}

export async function saveSenderRejection(
  db: D1Database,
  route: RoutingDecision,
  message: MessageMetadata,
  rejectReason: "SENDER_ADDRESS_BLOCKED" | "SENDER_DOMAIN_BLOCKED" | "SUBJECT_BLOCKED",
  searchSubject: (subject: string) => string = subjectSearchText,
): Promise<void> {
  try {
    await receiveLogStatement(
      db,
      {
        id: randomId("log"),
        receivedAt: message.receivedAt,
        aliasId: route.aliasId,
        rcptTo: message.rcptTo,
        aliasStatus: route.aliasStatus,
        routeType: "reject",
        result: "rejected",
        mailFrom: message.mailFrom,
        headerFrom: message.headerFrom,
        subject: message.subject,
        messageId: message.messageId,
        rawSize: message.rawSize,
        errorReason: rejectReason,
      },
      searchSubject,
    ).run();
  } catch (error) {
    logError("D1_WRITE_FAILED while logging sender rejection", error);
  }
}
