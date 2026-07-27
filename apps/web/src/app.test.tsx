import { describe, expect, it } from "vitest";
import { formatBytes, formatDate } from "./components.js";

describe("UI formatters", () => {
  it("formats byte counts", () => {
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(null)).toBe("—");
  });
  it("handles empty dates", () => {
    expect(formatDate(null)).toBe("—");
  });
});
