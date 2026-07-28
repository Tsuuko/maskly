import { deliver } from "./delivery.js";
import { metadata, saveDomainMismatch, saveRejection, saveResult } from "./persistence.js";
import { decideRoute, parseRecipient } from "./routing.js";
import type { DeliverySummary, Env, RoutingDecision } from "./types.js";

export default {
  async email(message: ForwardableEmailMessage, env: Env): Promise<void> {
    const recipient = parseRecipient(message.to);
    if (!recipient || recipient.domain !== env.MASKLY_EMAIL_DOMAIN.trim().toLowerCase()) {
      message.setReject("Address not available");
      await saveDomainMismatch(env.DB, {
        rcptTo: message.to.toLowerCase(),
        mailFrom: message.from || null,
      });
      return;
    }

    let route: RoutingDecision;
    try {
      route = await decideRoute(env.DB, recipient.localPart);
    } catch (error) {
      console.error("D1_LOOKUP_FAILED", error);
      throw error;
    }
    if (route.routeType === "reject") {
      message.setReject("Address not available");
      await saveRejection(env.DB, route, {
        rcptTo: message.to.toLowerCase(),
        mailFrom: message.from || null,
      });
      return;
    }

    const messageMetadata = metadata(message);
    const summary = await deliver(message, route.destinations, route.routeType);
    const raw = await rawForFailedDelivery(message, summary);
    await saveResult(env, raw, route, messageMetadata, summary);
  },
};

export { deliver, decideRoute, parseRecipient };

export async function rawForFailedDelivery(
  message: Pick<ForwardableEmailMessage, "raw">,
  delivery: Pick<DeliverySummary, "failures">,
): Promise<ArrayBuffer | null> {
  if (!delivery.failures.length) return null;
  try {
    return await new Response(message.raw).arrayBuffer();
  } catch (error) {
    console.error("Failed to read raw MIME after delivery failure", error);
    return null;
  }
}
