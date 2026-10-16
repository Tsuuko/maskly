import { subjectSearchText } from "@maskly/shared/subject";
import { deliver } from "./delivery.js";
import { decodedHeader, senderFromHeader } from "./headers.js";
import { logError } from "./log.js";
import { metadata, saveRejection, saveResult, saveSenderRejection } from "./persistence.js";
import { decideRoute, parseRecipient } from "./routing.js";
import type { DeliverySummary, Env, RoutingDecision } from "./types.js";

export default {
  async email(message, env): Promise<void> {
    const recipient = parseRecipient(message.to);
    if (!recipient) {
      message.setReject("Address not available");
      await saveRejection(
        env.DB,
        {
          aliasId: null,
          aliasStatus: "unregistered",
          routeType: "reject",
          destinations: [],
          rejectReason: "INVALID_RECIPIENT",
        },
        {
          rcptTo: message.to.toLowerCase(),
          mailFrom: message.from || null,
        },
      );
      return;
    }

    // Only the sender address is needed to route; the subject is decoded once
    // here and shared by the routing decision and the logged metadata.
    const headerFrom = senderFromHeader(message.headers.get("from"));
    let subject: string | null = null;
    const readSubject = () => (subject ??= decodedHeader(message.headers.get("subject")));
    // Shared by all filter scopes and persistence, only for this message.
    let searchableSubject: string | undefined;
    const searchSubject = (value: string) => (searchableSubject ??= subjectSearchText(value));
    let route: RoutingDecision;
    try {
      route = await decideRoute(
        env.DB,
        recipient.localPart,
        recipient.domain,
        [message.from, headerFrom],
        readSubject,
        searchSubject,
      );
    } catch (error) {
      logError("D1_LOOKUP_FAILED", error);
      throw error;
    }
    if (route.routeType === "reject") {
      const rejectReason = route.rejectReason;
      if (rejectReason === null) {
        // Exhaustiveness guard: a new RejectReason must be wired to a reject
        // message and a persistence path below, or this branch fails to compile.
        throw new Error("Unhandled reject reason: null");
      }
      const senderBlocked =
        rejectReason === "SENDER_ADDRESS_BLOCKED" || rejectReason === "SENDER_DOMAIN_BLOCKED";
      message.setReject(senderBlocked ? "Sender not allowed" : "Address not available");
      if (senderBlocked || rejectReason === "SUBJECT_BLOCKED") {
        await saveSenderRejection(
          env.DB,
          route,
          metadata(message, headerFrom, subject ?? decodedHeader(message.headers.get("subject"))),
          rejectReason,
          searchSubject,
        );
      } else {
        await saveRejection(env.DB, route, {
          rcptTo: message.to.toLowerCase(),
          mailFrom: message.from || null,
        });
      }
      return;
    }

    const messageMetadata = metadata(
      message,
      headerFrom,
      subject ?? decodedHeader(message.headers.get("subject")),
    );
    const summary = await deliver(message, route.destinations, route.routeType);
    const raw = await rawForFailedDelivery(message, summary);
    await saveResult(env, raw, route, messageMetadata, summary, searchSubject);
  },
} satisfies ExportedHandler<Env>;

export async function rawForFailedDelivery(
  message: Pick<ForwardableEmailMessage, "raw" | "rawSize">,
  delivery: Pick<DeliverySummary, "failures">,
): Promise<ReadableStream<Uint8Array> | null> {
  if (!delivery.failures.length) return null;
  // Cloudflare currently accepts inbound messages up to and including 25 MiB.
  if (
    !Number.isSafeInteger(message.rawSize) ||
    message.rawSize < 0 ||
    message.rawSize > 25 * 1024 * 1024
  ) {
    logError("Cannot persist failed-delivery MIME", new Error("Invalid raw size"));
    return null;
  }
  try {
    return message.raw;
  } catch (error) {
    logError("Failed to read raw MIME after delivery failure", error);
    return null;
  }
}
