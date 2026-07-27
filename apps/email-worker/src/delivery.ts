import type { DeliveryResult } from "@maskly/shared";
import type { DeliverySummary, DestinationRow } from "./types.js";

type ForwardableMessage = {
  canBeForwarded?: boolean;
  forward(destination: string): Promise<unknown>;
};

export async function deliver(
  message: ForwardableMessage,
  destinations: DestinationRow[],
  routeType: "alias" | "catch_all",
): Promise<DeliverySummary> {
  if (!destinations.length)
    return failureForAll(
      destinations,
      "NO_AVAILABLE_DESTINATION",
      "No verified destination is available.",
    );
  if (message.canBeForwarded === false)
    return failureForAll(
      destinations,
      "MESSAGE_NOT_FORWARDABLE",
      "Message cannot be forwarded by Cloudflare.",
    );
  const settled = await Promise.allSettled(
    destinations.map((destination) => message.forward(destination.email)),
  );
  const results: DeliveryResult[] = settled.map((outcome, index) => {
    const destination = destinations[index];
    if (!destination) throw new Error("Delivery result does not match a destination.");
    return outcome.status === "fulfilled"
      ? {
          destinationId: destination.id,
          email: destination.email,
          result: "forwarded",
          errorCode: null,
          errorMessage: null,
        }
      : {
          destinationId: destination.id,
          email: destination.email,
          result: "failed",
          errorCode: "FORWARD_FAILED",
          errorMessage: errorMessage(outcome.reason),
        };
  });
  return summarize(results, routeType);
}

function failureForAll(
  destinations: DestinationRow[],
  code: string,
  message: string,
): DeliverySummary {
  const results: DeliveryResult[] = destinations.length
    ? destinations.map((destination) => ({
        destinationId: destination.id,
        email: destination.email,
        result: "failed",
        errorCode: code,
        errorMessage: message,
      }))
    : [
        {
          destinationId: "unavailable",
          email: "",
          result: "failed",
          errorCode: code,
          errorMessage: message,
        },
      ];
  return summarize(results, "alias");
}

function summarize(results: DeliveryResult[], routeType: "alias" | "catch_all"): DeliverySummary {
  const successful = results.filter((item) => item.result === "forwarded").length;
  const failures = results
    .filter((item) => item.result === "failed")
    .map(({ destinationId, email, errorCode, errorMessage }) => ({
      destinationId,
      email,
      errorCode,
      errorMessage,
    }));
  const result =
    failures.length === 0
      ? routeType === "catch_all"
        ? "catch_all_forwarded"
        : "forwarded"
      : successful > 0
        ? "partial_failed"
        : "failed";
  return { result, results, failures, errorReason: failures[0]?.errorCode ?? null };
}
function errorMessage(value: unknown): string {
  return value instanceof Error ? value.message.slice(0, 500) : String(value).slice(0, 500);
}
