import { describe, expect, it } from "vitest";
import {
  generateLocalPart,
  MAX_BLOCKED_SENDERS_PER_TYPE,
  normalizeBlockedSenderAddress,
  normalizeBlockedSenderDomain,
  normalizeLocalPart,
  normalizeSubjectPattern,
  siteKeyFromUrl,
  validateBlockedSenderAddress,
  validateBlockedSenderDomain,
  validateLocalPart,
  validateSubjectPattern,
} from "./index.js";

describe("shared alias rules", () => {
  it("allows up to 1,000 blocked senders per type", () => {
    expect(MAX_BLOCKED_SENDERS_PER_TYPE).toBe(1_000);
  });

  it("normalizes and validates local parts", () => {
    expect(normalizeLocalPart("  Job-Hunting ")).toBe("job-hunting");
    expect(validateLocalPart("foo..bar")).toContain("consecutive");
    expect(validateLocalPart("foo.bar")).toBeNull();
  });

  it("generates configured aliases", () => {
    expect(generateLocalPart("random", { randomLength: 12 })).toHaveLength(12);
    expect(generateLocalPart("site_random", { siteName: "Amazon", randomLength: 6 })).toMatch(
      /^amazon-[a-z][a-z0-9]{5}$/,
    );
    expect(
      generateLocalPart("site_random", { siteName: "Example", randomLength: 6, sequence: 1 }),
    ).toMatch(/^example-1[a-z0-9]{5}$/);
    expect(
      generateLocalPart("site_random", { siteName: "Example", randomLength: 6, sequence: 10 }),
    ).toMatch(/^example-10[a-z0-9]{4}$/);
    expect(() =>
      generateLocalPart("site_random", { siteName: "Example", randomLength: 4, sequence: 10_000 }),
    ).toThrow("exceeds");
  });

  it("derives site keys", () => {
    expect(siteKeyFromUrl("https://sellercentral.amazon.co.jp/orders")).toBe("amazon.co.jp");
    expect(siteKeyFromUrl("https://accounts.google.com")).toBe("google.com");
  });

  it("normalizes and validates blocked senders", () => {
    expect(normalizeBlockedSenderAddress(" Store@Example.COM ")).toBe("store@example.com");
    expect(normalizeBlockedSenderDomain(" @Mail.Example.COM. ")).toBe("mail.example.com");
    expect(validateBlockedSenderAddress("store@example.com")).toBeNull();
    expect(validateBlockedSenderAddress("store+orders@example.com")).toBeNull();
    expect(validateBlockedSenderAddress("example.com")).toContain("complete email address");
    expect(validateBlockedSenderAddress("store@@example.com")).toContain("complete email address");
    expect(validateBlockedSenderAddress("store@orders@example.com")).toContain(
      "complete email address",
    );
    expect(validateBlockedSenderAddress("store name@example.com")).toContain("whitespace");
    expect(validateBlockedSenderDomain("mail.example.com")).toBeNull();
    expect(validateBlockedSenderDomain("com")).toContain("registrable domain");
  });

  it("normalizes and validates subject patterns", () => {
    expect(normalizeSubjectPattern("  Newsletter  ")).toBe("newsletter");
    expect(normalizeSubjectPattern("IMPORTANT\u3000Notice\t!!")).toBe("important notice !!");
    expect(validateSubjectPattern("newsletter")).toBeNull();
    expect(validateSubjectPattern("\t\u3000 ")).toContain("required");
    expect(validateSubjectPattern("a".repeat(257))).toContain("256 characters");
  });
});
