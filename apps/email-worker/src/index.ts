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
    let route: RoutingDecision;
    try {
      route = await decideRoute(
        env.DB,
        recipient.localPart,
        recipient.domain,
        [message.from, headerFrom],
        readSubject,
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
      if (rejectReason === "DOMAIN_NOT_ACCEPTED" || rejectReason === "INVALID_RECIPIENT") {
        message.setReject("Address not available");
        await saveRejection(env.DB, route, {
          rcptTo: message.to.toLowerCase(),
          mailFrom: message.from || null,
        });
        return;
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
    await saveResult(env, raw, route, messageMetadata, summary);
  },
} satisfies ExportedHandler<Env>;

export async function rawForFailedDelivery(
  message: Pick<ForwardableEmailMessage, "raw" | "rawSize">,
  delivery: Pick<DeliverySummary, "failures">,
): Promise<ArrayBuffer | null> {
  if (!delivery.failures.length) return null;
  // ponytail: cap instead of streaming; Worker rawSize is bounded by Cloudflare
  // inbound limits (well under 20MB today), so a size check is enough. Switch to
  // a streamed R2 put if oversized deliveries ever occur.
  if (message.rawSize > 20 * 1024 * 1024) {
    logError("Skipped oversized raw MIME for failed inbox", new Error("raw too large"));
    return null;
  }
  try {
    return await new Response(message.raw).arrayBuffer();
  } catch (error) {
    logError("Failed to read raw MIME after delivery failure", error);
    return null;
  }
}
