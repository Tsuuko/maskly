import { describe, expect, it, vi } from "vitest";
import { deliver } from "./delivery.js";
import { parseRecipient } from "./routing.js";

const destinations = [
  { id: "dst_main", email: "main@example.com" },
  { id: "dst_sub", email: "sub@example.com" },
];
describe("email routing", () => {
  it("normalizes recipients using the final at sign", () => {
    expect(parseRecipient(" Alias@Example.COM ")).toEqual({
      localPart: "alias",
      domain: "example.com",
    });
    expect(parseRecipient("invalid")).toBeNull();
  });
  it("continues forwarding after one destination fails", async () => {
    const forward = vi.fn(async (email: string) => {
      if (email.startsWith("sub")) throw new Error("mailbox unavailable");
    });
    const result = await deliver({ canBeForwarded: true, forward }, destinations, "alias");
    expect(forward).toHaveBeenCalledTimes(2);
    expect(result.result).toBe("partial_failed");
    expect(result.failures).toHaveLength(1);
  });
  it("does not forward a non-forwardable message", async () => {
    const forward = vi.fn();
    const result = await deliver({ canBeForwarded: false, forward }, destinations, "alias");
    expect(forward).not.toHaveBeenCalled();
    expect(result.result).toBe("failed");
    expect(result.failures[0]?.errorCode).toBe("MESSAGE_NOT_FORWARDABLE");
  });
  it("marks a successful catch-all delivery", async () => {
    const result = await deliver(
      { canBeForwarded: true, forward: vi.fn(async () => undefined) },
      destinations,
      "catch_all",
    );
    expect(result.result).toBe("catch_all_forwarded");
  });
});
