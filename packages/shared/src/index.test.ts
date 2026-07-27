import { describe, expect, it } from "vitest";
import {
  generateLocalPart,
  normalizeLocalPart,
  siteKeyFromUrl,
  validateLocalPart,
} from "./index.js";

describe("shared alias rules", () => {
  it("normalizes and validates local parts", () => {
    expect(normalizeLocalPart("  Job-Hunting ")).toBe("job-hunting");
    expect(validateLocalPart("foo..bar")).toContain("consecutive");
    expect(validateLocalPart("foo.bar")).toBeNull();
  });

  it("generates configured aliases", () => {
    expect(generateLocalPart("random", { randomLength: 12 })).toHaveLength(12);
    expect(generateLocalPart("site_random", { siteName: "Amazon", randomLength: 6 })).toMatch(
      /^amazon-[a-z0-9]{6}$/,
    );
  });

  it("derives site keys", () => {
    expect(siteKeyFromUrl("https://sellercentral.amazon.co.jp/orders")).toBe("amazon.co.jp");
    expect(siteKeyFromUrl("https://accounts.google.com")).toBe("google.com");
  });
});
