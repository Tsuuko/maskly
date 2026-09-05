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
      get: async (key: string) =>
        key.includes(".attachments/")
          ? null
          : { arrayBuffer: async () => new TextEncoder().encode(raw).buffer },
      put: async () => {},
    },
  } as unknown as Env;
}

it("serves cached attachments without reparsing the raw message", async () => {
  const raw = [
    "MIME-Version: 1.0",
    "Content-Type: image/png",
    'Content-Disposition: attachment; filename="image.png"',
    "",
    "image bytes",
  ].join("\r\n");
  let rawGets = 0;
  let cached = false;
  let puts = 0;
  const statement = {
    bind: () => statement,
    first: async () => ({ id: "f", r2_key: "f.eml", failed_destinations: "[]" }),
  };
  const bucket = {
    get: async (key: string) => {
      if (cached && key === "f.eml.attachments/0") {
        return {
          body: new Response("cached image").body,
          size: 12,
          httpMetadata: { contentType: "image/png" },
          customMetadata: { filename: "image.png" },
        };
      }
      if (key.includes(".attachments/")) return null;
      rawGets++;
      return { arrayBuffer: async () => new TextEncoder().encode(raw).buffer };
    },
    put: async () => {
      cached = true;
      puts++;
    },
  } as unknown as R2Bucket;
  const env = { DB: { prepare: () => statement }, FAILED_MAILS: bucket } as unknown as Env;
  const first = await app.request("/api/failed-inbox/f/attachments/0?inline=1", {}, env);
  const second = await app.request("/api/failed-inbox/f/attachments/0?inline=1", {}, env);
  expect(first.headers.get("Content-Disposition")).toMatch(/^inline;/);
  expect(second.headers.get("Content-Disposition")).toMatch(/^inline;/);
  expect(rawGets).toBe(1);
  expect(puts).toBe(1);
});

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
