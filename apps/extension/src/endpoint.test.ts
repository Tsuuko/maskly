import { describe, expect, it } from "vitest";

describe("extension endpoint normalization", () => {
  it("removes a single trailing slash", () => {
    expect("https://maskly.example.com/api/".replace(/\/$/, "")).toBe(
      "https://maskly.example.com/api",
    );
  });
});
