import { deliver } from "./delivery.js";
import { decodedHeader, senderFromHeader } from "./headers.js";
import { logError } from "./log.js";
import {
  metadata,
  saveDomainMismatch,
  saveRejection,
  saveResult,
  saveSenderRejection,
} from "./persistence.js";
import { decideRoute, isAcceptedDomain, parseRecipient } from "./routing.js";
import type { DeliverySummary, Env, RoutingDecision } from "./types.js";

export default {
  async email(message, env): Promise<void> {
    const recipient = parseRecipient(message.to);
    if (!recipient || !(await isAcceptedDomain(env.DB, recipient.domain))) {
      message.setReject("Address not available");
      await saveDomainMismatch(env.DB, {
        rcptTo: message.to.toLowerCase(),
        mailFrom: message.from || null,
      });
      return;
    }

    // Only the sender address is needed to route; defer the heavier header
    // decoding (subject, message-id) until a path that actually needs it.
    const headerFrom = senderFromHeader(message.headers.get("from"));
    let route: RoutingDecision;
    try {
      route = await decideRoute(
        env.DB,
        recipient.localPart,
        recipient.domain,
        [message.from, headerFrom],
        () => decodedHeader(message.headers.get("subject")),
      );
    } catch (error) {
      logError("D1_LOOKUP_FAILED", error);
      throw error;
    }
    if (route.routeType === "reject") {
      const rejectReason = route.rejectReason;
      const senderBlocked =
        rejectReason === "SENDER_ADDRESS_BLOCKED" || rejectReason === "SENDER_DOMAIN_BLOCKED";
      message.setReject(senderBlocked ? "Sender not allowed" : "Address not available");
      if (rejectReason && (senderBlocked || rejectReason === "SUBJECT_BLOCKED")) {
        await saveSenderRejection(env.DB, route, metadata(message, headerFrom), rejectReason);
      } else {
        await saveRejection(env.DB, route, {
          rcptTo: message.to.toLowerCase(),
          mailFrom: message.from || null,
        });
      }
      return;
    }

    const messageMetadata = metadata(message, headerFrom);
    const summary = await deliver(message, route.destinations, route.routeType);
    const raw = await rawForFailedDelivery(message, summary);
    await saveResult(env, raw, route, messageMetadata, summary);
  },
} satisfies ExportedHandler<Env>;

export async function rawForFailedDelivery(
  message: Pick<ForwardableEmailMessage, "raw">,
  delivery: Pick<DeliverySummary, "failures">,
): Promise<ArrayBuffer | null> {
  if (!delivery.failures.length) return null;
  try {
    return await new Response(message.raw).arrayBuffer();
  } catch (error) {
    logError("Failed to read raw MIME after delivery failure", error);
    return null;
  }
}
