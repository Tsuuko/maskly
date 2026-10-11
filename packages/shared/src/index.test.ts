import { describe, expect, it } from "vitest";
import { siteKeyFromUrlSync } from "./site-key.js";
import {
  generateLocalPart,
  MAX_BLOCKED_SENDERS_PER_TYPE,
  normalizeBlockedSenderAddress,
  normalizeBlockedSenderDomain,
  normalizeLocalPart,
  normalizeSubjectPattern,
  parseJsonArray,
  validateAliasCreation,
  validateBlockedSenderAddress,
  validateBlockedSenderDomain,
  validateLocalPart,
  validateSubjectPattern,
} from "./index.js";

describe("shared alias rules", () => {
  it("keeps JSON array parsing defensive and empty results independent", () => {
    for (const input of [null, undefined, "", "[]", " [ ] ", "{}", "invalid", '["a", 1]']) {
      expect(parseJsonArray(input)).toEqual([]);
    }
    const empty = parseJsonArray("[]");
    empty.push("changed");
    expect(parseJsonArray("[]")).toEqual([]);
    expect(parseJsonArray('["a", "b"]')).toEqual(["a", "b"]);
  });
  it("allows up to 1,000 blocked senders per type", () => {
    expect(MAX_BLOCKED_SENDERS_PER_TYPE).toBe(1_000);
  });
  it.each([
    [Array.from({ length: MAX_BLOCKED_SENDERS_PER_TYPE }, (_, index) => `pattern-${index}`)],
    [Array<string>(MAX_BLOCKED_SENDERS_PER_TYPE).fill("newsletter")],
    [Array<string>(MAX_BLOCKED_SENDERS_PER_TYPE).fill(" \t ")],
  ])("bounds raw subject patterns before deduplication and filtering", (patterns) => {
    const body = {
      generationMode: "random",
      destinationIds: ["destination"],
      blockedSubjectPatterns: patterns,
    };
    expect(validateAliasCreation(body, siteKeyFromUrlSync)).toHaveProperty("input");
    expect(
      validateAliasCreation(
        { ...body, blockedSubjectPatterns: [...patterns, patterns[0]] },
        siteKeyFromUrlSync,
      ),
    ).toMatchObject({ error: { status: 400, code: "TOO_MANY_BLOCKED_SENDERS" } });
  });

  it("normalizes and validates local parts", () => {
    expect(normalizeLocalPart("  Job-Hunting ")).toBe("job-hunting");
    expect(validateLocalPart("foo..bar")).toContain("consecutive");
    expect(validateLocalPart("foo.bar")).toBeNull();
    expect(validateLocalPart("foo+orders")).toBeNull();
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
    expect(siteKeyFromUrlSync("https://sellercentral.amazon.co.jp/orders")).toBe("amazon.co.jp");
    expect(siteKeyFromUrlSync("https://accounts.google.com")).toBe("google.com");
  });

  it("normalizes and validates blocked senders", async () => {
    expect(normalizeBlockedSenderAddress(" Store@Example.COM ")).toBe("store@example.com");
    expect(normalizeBlockedSenderDomain(" @Mail.Example.COM. ")).toBe("mail.example.com");
    await expect(validateBlockedSenderAddress("store@example.com")).resolves.toBeNull();
    await expect(validateBlockedSenderAddress("store+orders@example.com")).resolves.toBeNull();
    await expect(validateBlockedSenderAddress("example.com")).resolves.toContain(
      "complete email address",
    );
    await expect(validateBlockedSenderAddress("store@@example.com")).resolves.toContain(
      "complete email address",
    );
    await expect(validateBlockedSenderAddress("store@orders@example.com")).resolves.toContain(
      "complete email address",
    );
    await expect(validateBlockedSenderAddress("store name@example.com")).resolves.toContain(
      "whitespace",
    );
    await expect(validateBlockedSenderDomain("mail.example.com")).resolves.toBeNull();
    await expect(validateBlockedSenderDomain("com")).resolves.toContain("registrable domain");
  });

  it.each([
    "https://example.com",
    "example.com/path",
    "example.com:443",
    "example.com?x=1",
    "example.com#fragment",
    "example.com\\path",
    "//example.com",
    "example..com",
    "-mail.example.com",
    "mail_.example.com",
    "example.com..",
  ])("rejects non-hostname blocked sender domains: %s", async (domain) => {
    expect(await validateBlockedSenderDomain(domain)).not.toBeNull();
    expect(await validateBlockedSenderAddress(`sender@${domain}`)).not.toBeNull();
  });

  it.each([" @Mail.Example.COM. ", "example.com", "xn--bcher-kva.de"])(
    "keeps hostname normalization: %s",
    async (domain) => {
      expect(await validateBlockedSenderDomain(domain)).toBeNull();
      expect(
        await validateBlockedSenderAddress(`sender@${normalizeBlockedSenderDomain(domain)}`),
      ).toBeNull();
    },
  );
  it("normalizes and validates subject patterns", () => {
    expect(normalizeSubjectPattern(" Ａ\u200dＰＰＬＥ ")).toBe("apple");
    expect(validateSubjectPattern("\u202eapple\u202c")).toContain("bidirectional");
    expect(validateSubjectPattern("\u2066\u2069")).toContain("bidirectional");
    expect(
      validateAliasCreation(
        {
          generationMode: "random",
          destinationIds: ["d"],
          blockedSubjectPatterns: ["apple", "\u202eapple\u202c"],
        },
        siteKeyFromUrlSync,
      ),
    ).toMatchObject({ error: { code: "INVALID_BLOCKED_SUBJECT" } });
    expect(normalizeSubjectPattern("  Newsletter  ")).toBe("newsletter");
    expect(normalizeSubjectPattern("IMPORTANT\u3000Notice\t!!")).toBe("important notice !!");
    expect(validateSubjectPattern("newsletter")).toBeNull();
    expect(validateSubjectPattern("\t\u3000 ")).toContain("required");
    expect(validateSubjectPattern("a".repeat(257))).toContain("256 characters");
  });
});
