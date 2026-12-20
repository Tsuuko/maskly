import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { paged, pageParams } from "./http.js";
import { mergeNumberingSites, resolveAliasDomain } from "./routes/aliases.js";
import { sanitizeEmailHtml } from "./sanitize.js";
import {
  destinationSyncQueries,
  fetchCloudflareAddresses,
  fetchRoutingDomains,
} from "./routes/cloudflare.js";

import worker from "./index.js";
import type { Env } from "./types.js";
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

describe("scheduled cleanup", () => {
  it("deletes logs older than 60 days using the same ISO timestamp format", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-05T12:00:00.000Z"));
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec("CREATE TABLE receive_logs (received_at TEXT NOT NULL)");
    sqlite.exec(
      "INSERT INTO receive_logs VALUES ('2026-07-07T11:59:59.999Z'), ('2026-07-07T12:00:00.000Z'), ('2026-07-08T00:00:00.000Z')",
    );
    const db = {
      prepare(sql: string) {
        return {
          bind(...values: string[]) {
            return { run: async () => sqlite.prepare(sql).run(...values) };
          },
        };
      },
    } as unknown as Env["DB"];
    let cleanup: Promise<unknown> | undefined;
    const ctx = {
      waitUntil: (promise: Promise<unknown>) => {
        cleanup = promise;
      },
    } as unknown as ExecutionContext;
    await worker.scheduled({} as ScheduledController, { DB: db } as Env, ctx);
    await cleanup;
    expect(
      sqlite.prepare("SELECT received_at FROM receive_logs ORDER BY received_at").all(),
    ).toEqual([
      { received_at: "2026-07-07T12:00:00.000Z" },
      { received_at: "2026-07-08T00:00:00.000Z" },
    ]);
    sqlite.close();
    vi.useRealTimers();
  });
});

describe("numbering site merge", () => {
  it("merges counters and alias counts, returning nextNumber from next_number", () => {
    const counters = [
      { site_key: "amazon.co.jp", next_number: 13, updated_at: "2026-07-27T14:20:00.000Z" },
      { site_key: "github.com", next_number: 5, updated_at: "2026-07-26T09:15:00.000Z" },
    ];
    const aliasCounts = [
      {
        site_key: "github.com",
        alias_count: 2,
        latest_alias_updated: "2026-07-25T08:00:00.000Z",
      },
      {
        site_key: "example-bank.jp",
        alias_count: 1,
        latest_alias_updated: "2026-07-24T17:40:00.000Z",
      },
    ];
    const result = mergeNumberingSites(counters, aliasCounts);
    expect(result).toEqual([
      {
        siteKey: "github.com",
        aliasCount: 2,
        nextNumber: 5,
        updatedAt: "2026-07-26T09:15:00.000Z",
      },
      {
        siteKey: "example-bank.jp",
        aliasCount: 1,
        nextNumber: 1,
        updatedAt: "2026-07-24T17:40:00.000Z",
      },
      {
        siteKey: "amazon.co.jp",
        aliasCount: 0,
        nextNumber: 13,
        updatedAt: "2026-07-27T14:20:00.000Z",
      },
    ]);
  });

  it("orders sites with the same alias count by site key", () => {
    const result = mergeNumberingSites(
      [{ site_key: "b.com", next_number: 1, updated_at: "2026-08-01T00:00:00.000Z" }],
      [
        { site_key: "c.com", alias_count: 1, latest_alias_updated: null },
        { site_key: "a.com", alias_count: 1, latest_alias_updated: null },
        { site_key: "d.com", alias_count: 4, latest_alias_updated: null },
      ],
    );
    expect(result.map((site) => site.siteKey)).toEqual(["d.com", "a.com", "c.com", "b.com"]);
  });

  it("handles empty input", () => {
    expect(mergeNumberingSites([], [])).toEqual([]);
  });

  it("prefers counter updated_at over alias latest_alias_updated", () => {
    const result = mergeNumberingSites(
      [{ site_key: "x.com", next_number: 1, updated_at: "2026-08-01T00:00:00.000Z" }],
      [
        {
          site_key: "x.com",
          alias_count: 3,
          latest_alias_updated: "2026-07-01T00:00:00.000Z",
        },
      ],
    );
    expect(result[0]?.updatedAt).toBe("2026-08-01T00:00:00.000Z");
  });
});

describe("failed email HTML", () => {
  it.each([
    'image-set("https://tracker.example/pixel" 1x)',
    '-webkit-image-set("https://tracker.example/pixel" 1x)',
    'url("https://tracker.example/pixel")',
    String.raw`u\72l("https://tracker.example/pixel")`,
  ])("removes background image syntax: %s", (background) => {
    const result = sanitizeEmailHtml(
      `<div style='background:${background};background-color:#fff;color:red' onclick='alert(1)'>Safe</div><script>alert(1)</script>`,
      [],
      "test",
    );
    expect(result.html).not.toContain("tracker.example");
    expect(result.html).not.toContain("background:");
    expect(result.html).toContain("background-color:#fff");
    expect(result.html).toContain("color:red");
    expect(result.html).not.toContain("onclick");
    expect(result.html).not.toContain("script");
    expect(result.hasExternalImages).toBe(false);
  });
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
  it("strips data-external-src supplied by the email", () => {
    const result = sanitizeEmailHtml(
      '<img data-external-src="https://tracker.example/pixel.gif"><img src="https://tracker.example/real.gif" data-external-src="javascript:alert(1)">',
      [],
      "fin_test",
    );

    expect(result.html).not.toContain("javascript:");
    expect(result.html).not.toContain("pixel.gif");
    expect(result.html).toContain('data-external-src="https://tracker.example/real.gif"');
  });
});

describe("destination sync", () => {
  it("loads every Cloudflare API page before returning addresses", async () => {
    const requestedPages: number[] = [];
    const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
      // eslint-disable-next-line @typescript-eslint/no-base-to-string -- tests always pass string URLs
      const url = new URL(String(input));
      const page = Number(url.searchParams.get("page"));
      requestedPages.push(page);
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer runtime-token");
      return Response.json({
        success: true,
        result: [{ id: `address-${page}`, email: `user-${page}@example.com`, verified: null }],
        result_info: { total_pages: 2 },
      });
    };

    const addresses = await fetchCloudflareAddresses("account-id", "runtime-token", fetcher);

    expect(requestedPages).toEqual([1, 2]);
    expect(addresses.map((address) => address.email)).toEqual([
      "user-1@example.com",
      "user-2@example.com",
    ]);
  });

  it("fails the complete sync when a later Cloudflare API page fails", async () => {
    const fetcher = async (input: RequestInfo | URL) => {
      // eslint-disable-next-line @typescript-eslint/no-base-to-string -- tests always pass string URLs
      const page = Number(new URL(String(input)).searchParams.get("page"));
      return page === 1
        ? Response.json({
            success: true,
            result: [{ id: "address-1", email: "user-1@example.com", verified: null }],
            result_info: { total_pages: 2 },
          })
        : Response.json(
            { success: false, errors: [{ message: "Second page unavailable" }] },
            { status: 503 },
          );
    };

    await expect(
      fetchCloudflareAddresses("account-id", "runtime-token", fetcher),
    ).rejects.toMatchObject({ code: "DESTINATION_SYNC_FAILED" });
  });

  it("keeps multi-row D1 upserts within the binding and query limits", () => {
    const addresses = Array.from({ length: 200 }, (_, index) => ({
      id: `address-${index}`,
      email: `user-${index}@example.com`,
      verified: "2026-07-29T00:00:00Z",
    }));

    const queries = destinationSyncQueries(addresses, "2026-07-29T00:00:00Z");

    expect(queries).toHaveLength(14);
    expect(Math.max(...queries.map((query) => query.values.length))).toBeLessThanOrEqual(100);
  });
});

describe("domain sync", () => {
  it("keeps only zones whose enabled catch-all forwards to this worker", async () => {
    const calls: string[] = [];
    const fetcher = async (input: RequestInfo | URL) => {
      // eslint-disable-next-line @typescript-eslint/no-base-to-string -- tests always pass string URLs
      const url = String(input);
      calls.push(url);
      if (url.includes("/zones?")) {
        return Response.json({
          success: true,
          result: [
            { id: "zone_match", name: "Match.Example" },
            { id: "zone_forward", name: "forward.example" },
            { id: "zone_disabled", name: "disabled.example" },
          ],
          result_info: { total_pages: 1 },
        });
      }
      if (url.endsWith("/zones/zone_match/email/routing/rules/catch_all")) {
        return Response.json({
          success: true,
          result: { enabled: true, actions: [{ type: "worker", value: ["maskly-email"] }] },
        });
      }
      if (url.endsWith("/zones/zone_forward/email/routing/rules/catch_all")) {
        return Response.json({
          success: true,
          result: { enabled: true, actions: [{ type: "forward" }] },
        });
      }
      // disabled zone: catch-all present but not enabled
      return Response.json({
        success: true,
        result: { enabled: false, actions: [{ type: "worker", value: ["maskly-email"] }] },
      });
    };

    const domains = await fetchRoutingDomains(
      "account-id",
      "maskly-email",
      "runtime-token",
      fetcher,
    );
    expect(domains).toEqual(["match.example"]);
    expect(calls.filter((url) => url.includes("/rules/catch_all"))).toHaveLength(3);
  });

  it("fails when the Cloudflare zone lookup errors", async () => {
    const fetcher = async () =>
      Response.json({ success: false, errors: [{ message: "no access" }] }, { status: 403 });
    await expect(
      fetchRoutingDomains("account-id", "maskly-email", "runtime-token", fetcher),
    ).rejects.toMatchObject({ code: "DOMAIN_SYNC_FAILED" });
  });
});

describe("alias domain resolution", () => {
  function mockDomainDb(defaultRow: unknown, lookupRow: unknown) {
    const resolve = (sql: string) => {
      if (sql.includes("is_default = 1")) return defaultRow;
      if (sql.includes("WHERE domain = ?")) return lookupRow;
      return null;
    };
    const statement = (sql: string) => ({
      first: async () => resolve(sql),
      bind: () => statement(sql),
    });
    return {
      prepare: (sql: string) => statement(sql),
    } as unknown as Parameters<typeof resolveAliasDomain>[0];
  }

  it("falls back to the configured default domain when none is requested", async () => {
    await expect(
      resolveAliasDomain(mockDomainDb({ domain: "example.com" }, null), undefined),
    ).resolves.toBe("example.com");
  });

  it("rejects creation when no domain is configured at all", async () => {
    await expect(resolveAliasDomain(mockDomainDb(null, null), undefined)).rejects.toMatchObject({
      code: "NO_DOMAIN",
    });
  });

  it("accepts an explicit registered domain, case-insensitively", async () => {
    await expect(
      resolveAliasDomain(mockDomainDb(null, { domain: "other.dev" }), "OTHER.dev"),
    ).resolves.toBe("other.dev");
  });

  it("rejects an unregistered domain", async () => {
    await expect(resolveAliasDomain(mockDomainDb(null, null), "ghost.dev")).rejects.toMatchObject({
      code: "UNKNOWN_DOMAIN",
    });
  });

  it("rejects an invalid domain format before hitting the database", async () => {
    await expect(resolveAliasDomain(mockDomainDb(null, null), "not valid")).rejects.toMatchObject({
      code: "INVALID_DOMAIN",
    });
  });
});
