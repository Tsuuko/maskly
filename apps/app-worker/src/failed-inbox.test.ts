import { describe, expect, it } from "vitest";
import { app } from "./index.js";
import type { Env } from "./types.js";

function attachmentEnv(mimeType: string): Env {
  const raw = [
    "MIME-Version: 1.0",
    `Content-Type: ${mimeType}`,
    'Content-Disposition: attachment; filename="test-file"',
    "",
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  ].join("\r\n");
  const statement = {
    bind: () => statement,
    first: async () => ({ id: "f", r2_key: "f.eml", failed_destinations: "[]" }),
  };
  return {
    DB: { prepare: () => statement },
    FAILED_MAILS: {
      get: async () => ({ arrayBuffer: async () => new TextEncoder().encode(raw).buffer }),
    },
  } as unknown as Env;
}

describe("attachment security", () => {
  it.each(["image/svg+xml", "text/html"])(
    "downloads %s even when inline is requested",
    async (mimeType) => {
      const response = await app.request(
        "/api/failed-inbox/f/attachments/0?inline=1",
        {},
        attachmentEnv(mimeType),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Disposition")).toMatch(/^attachment;/);
      expect(response.headers.get("Content-Security-Policy")).toBe("sandbox; default-src 'none'");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    },
  );

  it("allows raster images inline", async () => {
    const response = await app.request(
      "/api/failed-inbox/f/attachments/0?inline=1",
      {},
      attachmentEnv("image/png"),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toMatch(/^inline;/);
    expect(response.headers.get("Content-Security-Policy")).toContain("sandbox");
  });
});
