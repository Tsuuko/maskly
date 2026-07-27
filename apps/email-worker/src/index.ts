import { deliver } from "./delivery.js";
import { metadata, saveDomainMismatch, saveRejection, saveResult } from "./persistence.js";
import { decideRoute, parseRecipient } from "./routing.js";
import type { Env, RoutingDecision } from "./types.js";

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

    const raw = await new Response(message.raw).arrayBuffer();
    const messageMetadata = await metadata(raw, message.to.toLowerCase(), message.from || null);
    const summary = await deliver(message, route.destinations, route.routeType);
    await saveResult(env, raw, route, messageMetadata, summary);
  },
};

export { deliver, decideRoute, parseRecipient };
