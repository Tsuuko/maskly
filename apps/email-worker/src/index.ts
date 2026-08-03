import { deliver } from "./delivery.js";
import { logError } from "./log.js";
import {
  metadata,
  saveDomainMismatch,
  saveRejection,
  saveResult,
  saveSenderRejection,
} from "./persistence.js";
import { blockedSenderReason, decideRoute, parseRecipient } from "./routing.js";
import type { DeliverySummary, Env, RoutingDecision } from "./types.js";

export default {
  async email(message, env): Promise<void> {
    const recipient = parseRecipient(message.to);
    if (!recipient || recipient.domain !== env.MASKLY_EMAIL_DOMAIN.trim().toLowerCase()) {
      message.setReject("Address not available");
      await saveDomainMismatch(env.DB, {
        rcptTo: message.to.toLowerCase(),
        mailFrom: message.from || null,
      });
      return;
    }

    const messageMetadata = metadata(message);
    let route: RoutingDecision;
    try {
      route = await decideRoute(env.DB, recipient.localPart, [
        message.from,
        messageMetadata.headerFrom,
      ]);
    } catch (error) {
      logError("D1_LOOKUP_FAILED", error);
      throw error;
    }
    if (route.routeType === "reject") {
      const senderRejectReason =
        route.rejectReason === "SENDER_ADDRESS_BLOCKED"
          ? "SENDER_ADDRESS_BLOCKED"
          : route.rejectReason === "SENDER_DOMAIN_BLOCKED"
            ? "SENDER_DOMAIN_BLOCKED"
            : null;
      message.setReject(senderRejectReason ? "Sender not allowed" : "Address not available");
      if (senderRejectReason) {
        await saveSenderRejection(env.DB, route, messageMetadata, senderRejectReason);
      } else {
        await saveRejection(env.DB, route, {
          rcptTo: message.to.toLowerCase(),
          mailFrom: message.from || null,
        });
      }
      return;
    }

    const summary = await deliver(message, route.destinations, route.routeType);
    const raw = await rawForFailedDelivery(message, summary);
    await saveResult(env, raw, route, messageMetadata, summary);
  },
} satisfies ExportedHandler<Env>;

export { blockedSenderReason, deliver, decideRoute, parseRecipient };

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
