import { describe, expect, it } from "vitest";
import { paged, pageParams } from "./http.js";
import { sanitizeEmailHtml } from "./routes/failed-inbox.js";

describe("API paging", () => {
  it("clamps invalid values to defaults", () => {
    expect(pageParams(new URL("https://example.test/?page=-1&limit=500"))).toEqual({
      page: 1,
      limit: 50,
      offset: 0,
    });
  });
  it("reports total pages", () => {
    expect(paged([1, 2], 2, 2, 5)).toMatchObject({ page: 2, totalPages: 3 });
  });
});

describe("failed email HTML", () => {
  it("keeps links, rewrites CID images, and defers external images", () => {
    const result = sanitizeEmailHtml(
      '<a href="https://example.com">Open</a><img src="cid:logo"><img src="https://tracker.example/pixel.gif">',
      [
        {
          filename: "logo.png",
          mimeType: "image/png",
          disposition: "inline",
          related: true,
          contentId: "<logo>",
          content: new Uint8Array([1, 2, 3]),
        },
      ],
      "fin_test",
    );

    expect(result.html).toContain('href="https://example.com"');
    expect(result.html).toContain('target="_blank"');
    expect(result.html).toContain("/api/failed-inbox/fin_test/attachments/0?inline=1");
    expect(result.html).toContain('data-external-src="https://tracker.example/pixel.gif"');
    expect(result.html).not.toContain('<img src="https://tracker.example/pixel.gif"');
    expect(result.hasExternalImages).toBe(true);
  });
});
