import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { handlers } from "./handlers.js";
import { mockState, resetMockState } from "./state.js";

const server = setupServer(...handlers);
const request = (path: string, init?: RequestInit) => fetch(`http://localhost${path}`, init);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  resetMockState();
});
afterAll(() => server.close());

describe("Web API mocks", () => {
  it("returns settings and persists updates", async () => {
    const initial = await request("/api/settings");
    const initialSettings = (await initial.json()).data;
    expect(initialSettings.domains[0].domain).toBe("alias.maskly.test");
    expect(initialSettings.domains.find((d: { isDefault: boolean }) => d.isDefault)?.id).toBe(
      "dom_main",
    );
    expect(initialSettings.emailWorkerMetricsUrl).toBe(
      "https://dash.cloudflare.com/mock-account/workers/services/view/maskly-email/production/metrics",
    );

    const update = await request("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        defaultRandomLength: 16,
        defaultIncrementalPrefix: true,
        blockedSenderAddresses: [" News@Example.COM "],
        blockedSenderDomains: [" @Spam.Example. "],
      }),
    });
    expect(update.ok).toBe(true);
    expect(mockState.settings.defaultRandomLength).toBe(16);
    expect(mockState.settings.defaultIncrementalPrefix).toBe(true);
    expect(mockState.settings.catchAllDestinationIds).toEqual(["dst_main"]);
    expect(mockState.settings.blockedSenderAddresses).toEqual(["news@example.com"]);
    expect(mockState.settings.blockedSenderDomains).toEqual(["spam.example"]);

    const clear = await request("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultDestinationId: null }),
    });
    expect(clear.ok).toBe(true);
    expect(mockState.settings.defaultDestinationId).toBeNull();
  });

  it("manages blocking lists via the dedicated endpoint", async () => {
    const initial = await request("/api/blocking");
    const data = (await initial.json()).data;
    expect(data.blockedSubjectPatterns).toEqual(["newsletter", "unsubscribe"]);
    expect(data.allBlockedSubjectPatterns).toEqual(["credential reset"]);

    const update = await request("/api/blocking", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        blockedSubjectPatterns: [" SPAM ", "Newsletter", "spam"],
        allBlockedSubjectPatterns: [" Reset ", "reset"],
      }),
    });
    expect(update.ok).toBe(true);
    expect(mockState.settings.blockedSubjectPatterns).toEqual(["newsletter", "spam"]);
    expect(mockState.settings.allBlockedSubjectPatterns).toEqual(["reset"]);
  });

  it("blocks an unregistered recipient as a disabled alias", async () => {
    const res = await request("/api/logs/blocked-recipient", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rcptTo: "Conference-2026@alias.maskly.test" }),
    });
    expect(res.status).toBe(204);
    const created = mockState.aliases.find(
      (alias) => alias.localPart === "conference-2026" && alias.domain === "alias.maskly.test",
    );
    expect(created?.status).toBe("disabled");

    // Idempotent: blocking the same address again succeeds without a second alias.
    const again = await request("/api/logs/blocked-recipient", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rcptTo: "conference-2026@alias.maskly.test" }),
    });
    expect(again.status).toBe(204);
    expect(
      mockState.aliases.filter(
        (alias) => alias.localPart === "conference-2026" && alias.domain === "alias.maskly.test",
      ),
    ).toHaveLength(1);
  });

  it.each(["/api/logs", "/api/failed-inbox"])(
    "searches visible subject text in mock %s",
    async (path) => {
      const item = path === "/api/logs" ? mockState.logs[0]! : mockState.failedItems[0]!;
      item.subject = "【\u202epa\u202c\u2069\u2066\u202elp\u202c\u2069e】ご利用\u200c中";
      const response = await request(`${path}?q=apple`);
      expect(await response.json()).toMatchObject({
        data: { items: [{ id: item.id, subject: item.subject }] },
      });
    },
  );
  it("rejects bidi controls in mock rules before normalization", async () => {
    const response = await request("/api/blocking", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ allBlockedSubjectPatterns: ["\u202eapple\u202c"] }),
    });
    expect(response.status).toBe(400);
  });

  it("refuses to block a live alias", async () => {
    const res = await request("/api/logs/blocked-recipient", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rcptTo: "amazon-k8x4p9@alias.maskly.test" }),
    });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("ALIAS_ACTIVE");
  });

  it("manages email domains and resolves them when creating aliases", async () => {
    // Initial mock state has three domains; alias.maskly.test is the default.
    expect(mockState.settings.domains).toHaveLength(3);

    // Adding a new domain keeps it non-default.
    const added = await request("/api/domains", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ domain: "added.example.com" }),
    });
    expect(added.status).toBe(201);
    expect(mockState.settings.domains).toHaveLength(4);
    const target = mockState.settings.domains.find((d) => d.domain === "added.example.com");
    expect(target?.isDefault).toBe(false);

    // Duplicate add (case-insensitive) is rejected.
    const dup = await request("/api/domains", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ domain: "ADDED.example.com" }),
    });
    expect(dup.status).toBe(409);

    // Promote the new domain to default.
    const patched = await request(`/api/domains/${target?.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isDefault: true }),
    });
    expect(patched.ok).toBe(true);
    expect(mockState.settings.domains.find((d) => d.isDefault)?.id).toBe(target?.id);

    // Creating an alias without a domain uses the current default.
    const implicit = await request("/api/aliases", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        generationMode: "manual",
        localPart: "implicit",
        destinationIds: ["dst_main"],
      }),
    });
    expect((await implicit.json()).data.fullAddress).toBe("implicit@added.example.com");

    // Creating with an explicit domain overrides the default.
    const explicit = await request("/api/aliases", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        generationMode: "manual",
        localPart: "explicit",
        domain: "alias.maskly.test",
        destinationIds: ["dst_main"],
      }),
    });
    expect((await explicit.json()).data.fullAddress).toBe("explicit@alias.maskly.test");

    // Deleting the current default promotes another domain.
    const deleted = await request(`/api/domains/${target?.id}`, { method: "DELETE" });
    expect(deleted.ok).toBe(true);
    expect(mockState.settings.domains).toHaveLength(3);
    expect(mockState.settings.domains.find((d) => d.isDefault)?.id).toBe(
      mockState.settings.domains[0]?.id,
    );
  });

  it("syncs domains from Cloudflare additively", async () => {
    expect((await (await request("/api/settings")).json()).data.domains).toHaveLength(3);

    const synced = (await (await request("/api/domains/sync", { method: "POST" })).json()).data;
    expect(synced.added).toBe(1);

    const after = (await (await request("/api/settings")).json()).data.domains;
    expect(after.map((d: { domain: string }) => d.domain)).toContain("synced.example.com");
    expect(after.find((d: { domain: string }) => d.domain === "mohu2.dev")?.verified).toBe(false);

    // re-sync does not duplicate
    expect((await (await request("/api/domains/sync", { method: "POST" })).json()).data.added).toBe(
      0,
    );
  });

  it("limits local-part searches to alias names", async () => {
    const alias = mockState.aliases.find((item) => item.id === "als_github")!;
    alias.localPart = "tsuuko";
    for (const item of mockState.aliases) {
      item.domain = "tsuuko.dev";
      item.label = "tsuuko";
      item.note = "tsuuko";
      item.siteUrl = "https://tsuuko.dev";
      item.destinations = [{ id: "dst_main", email: "tsuuko@example.com", status: "verified" }];
    }
    const response = await request("/api/aliases?status=active&local_part=%20TSUUKO%20&limit=1");
    expect(await response.json()).toMatchObject({
      data: { items: [{ id: alias.id }], total: 1, totalPages: 1 },
    });
  });

  it("filters aliases and creates a manual alias", async () => {
    const filtered = await request("/api/aliases?status=active&q=github");
    const page = (await filtered.json()).data;
    expect(page.items).toHaveLength(1);
    expect(page.items[0].id).toBe("als_github");

    const created = await request("/api/aliases", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        generationMode: "manual",
        localPart: "project-updates",
        destinationIds: ["dst_main"],
      }),
    });
    expect(created.status).toBe(201);
    expect((await created.json()).data.fullAddress).toBe("project-updates@alias.maskly.test");
  });

  it("numbers site aliases independently when the setting is enabled", async () => {
    await request("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultIncrementalPrefix: true }),
    });

    const create = (siteName: string, siteUrl: string, incrementalPrefix?: boolean) =>
      request("/api/aliases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          generationMode: "site_random",
          siteName,
          siteUrl,
          randomLength: 6,
          destinationIds: ["dst_main"],
          ...(incrementalPrefix === undefined ? {} : { incrementalPrefix }),
        }),
      });

    const first = (await (await create("Example", "https://example.com")).json()).data;
    const second = (await (await create("Example", "https://example.com")).json()).data;
    const other = (await (await create("Other", "https://other.example")).json()).data;

    expect(first.localPart).toMatch(/^example-1[a-z0-9]{5}$/);
    expect(second.localPart).toMatch(/^example-2[a-z0-9]{5}$/);
    expect(other.localPart).toMatch(/^other-1[a-z0-9]{5}$/);

    // A per-request flag overrides the account default.
    const unnumbered = (await (await create("Example", "https://example.com", false)).json()).data;
    expect(unnumbered.localPart).toMatch(/^example-[a-z][a-z0-9]{5}$/);

    const invalid = await create("Example", "https://example.com", "yes" as unknown as boolean);
    expect(invalid.status).toBe(400);
  });

  it("edits the next site number without changing the alias list", async () => {
    const initial = await request("/api/aliases/numbering");
    const initialPage = (await initial.json()).data;
    const amazon = initialPage.items.find(
      (site: { siteKey: string }) => site.siteKey === "amazon.co.jp",
    );
    expect(amazon).toMatchObject({ nextNumber: 13, aliasCount: 1 });

    const update = await request("/api/aliases/numbering/amazon.co.jp", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nextNumber: 10 }),
    });
    expect(update.ok).toBe(true);
    expect((await update.json()).data.nextNumber).toBe(10);
    expect(mockState.aliases).toHaveLength(150);
  });

  it("does not advance a site's mock number while the prefix setting is off", async () => {
    const create = () =>
      request("/api/aliases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          generationMode: "site_random",
          siteName: "Example",
          siteUrl: "https://example.com",
          randomLength: 6,
          destinationIds: ["dst_main"],
        }),
      });

    const first = (await (await create()).json()).data;
    expect(first.localPart).toMatch(/^example-[a-z][a-z0-9]{5}$/);
    const numbering = await request("/api/aliases/numbering");
    const numberingPage = (await numbering.json()).data;
    const example = numberingPage.items.find(
      (site: { siteKey: string }) => site.siteKey === "example.com",
    );
    expect(example.nextNumber).toBe(1);
  });

  it("resets a site counter via patch", async () => {
    const res = await request("/api/aliases/numbering/github.com", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nextNumber: 1 }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).data.nextNumber).toBe(1);

    const gone = await request("/api/aliases/numbering/github.com", { method: "DELETE" });
    expect(gone.status).toBe(404);
  });

  it("requires soft deletion before permanent alias deletion", async () => {
    const rejected = await request("/api/aliases/als_github/permanent", { method: "DELETE" });
    expect(rejected.status).toBe(409);

    expect((await request("/api/aliases/als_github", { method: "DELETE" })).status).toBe(204);
    expect((await request("/api/aliases/als_github/permanent", { method: "DELETE" })).status).toBe(
      204,
    );
    expect(mockState.aliases.some((alias) => alias.id === "als_github")).toBe(false);
  });

  it("keeps alias updates atomic when destination validation fails", async () => {
    const alias = mockState.aliases.find((item) => item.id === "als_github");
    const response = await request("/api/aliases/als_github", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "deleted", destinationIds: ["dst_pending"] }),
    });

    expect(response.status).toBe(400);
    expect(alias?.status).toBe("active");
    expect(alias?.deletedAt).toBeNull();
  });

  it("rejects invalid optional string values without clearing fields", async () => {
    const alias = mockState.aliases.find((item) => item.id === "als_github");
    const response = await request("/api/aliases/als_github", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: 42 }),
    });

    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("INVALID_INPUT");
    expect(alias?.label).toBe("GitHub");
  });

  it("updates an alias address, label, and note", async () => {
    const response = await request("/api/aliases/als_github", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        localPart: "github-security",
        label: "Security",
        note: "Updated from the extension",
      }),
    });

    expect(response.ok).toBe(true);
    expect((await response.json()).data).toMatchObject({
      localPart: "github-security",
      fullAddress: "github-security@alias.maskly.test",
      label: "Security",
      note: "Updated from the extension",
    });
  });

  it("serves export and raw MIME downloads through fetch handlers", async () => {
    const exported = await request("/api/aliases/export?format=csv&status=active");
    expect(exported.headers.get("Content-Disposition")).toContain("maskly-aliases.csv");
    expect(await exported.text()).toContain("github-p7m2qx@alias.maskly.test");

    const raw = await request("/api/failed-inbox/fin_github/raw");
    expect(raw.headers.get("Content-Type")).toContain("message/rfc822");
    expect(await raw.text()).toContain("Security alert for your repository");
  });

  it("matches Worker behavior for invalid list filters", async () => {
    const logs = await request("/api/logs?result=unknown&limit=100");
    const logData = (await logs.json()).data;
    expect(logData.items).toHaveLength(100);
    expect(logData.nextCursor).toBeTruthy();

    const exported = await request("/api/aliases/export?status=unknown");
    expect(exported.status).toBe(400);
    expect((await exported.json()).error.code).toBe("INVALID_STATUS");
  });

  it("paginates receive logs with a stable cursor", async () => {
    const first = await request("/api/logs?limit=1");
    const firstData = (await first.json()).data;
    expect(firstData.items).toHaveLength(1);
    expect(firstData.nextCursor).toBeTruthy();

    const second = await request(
      `/api/logs?limit=1&cursor=${encodeURIComponent(firstData.nextCursor)}`,
    );
    const secondData = (await second.json()).data;
    expect(secondData.items).toHaveLength(1);
    expect(secondData.items[0].id).not.toBe(firstData.items[0].id);

    const invalid = await request("/api/logs?cursor=invalid");
    expect(invalid.status).toBe(400);
    expect((await invalid.json()).error.code).toBe("INVALID_CURSOR");
  });

  it.each([
    ["an invalid timestamp", { receivedAt: "not-a-date", id: "log_1" }],
    ["an invalid id", { receivedAt: "2026-08-29T00:00:00.000Z", id: "log id" }],
  ])("rejects a cursor with %s", async (_label, payload) => {
    const cursor = btoa(JSON.stringify(payload))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
    const response = await request(`/api/logs?cursor=${encodeURIComponent(cursor)}`);
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("INVALID_CURSOR");
  });

  it("marks a failed inbox item as read when opening details", async () => {
    const response = await request("/api/failed-inbox/fin_github");
    const detail = (await response.json()).data;
    expect(detail.status).toBe("read");
    expect(detail.body.text).toContain("could not be delivered");
    expect(detail.body.html).toContain("mocked HTML message");
    expect(detail.body.hasExternalImages).toBe(true);
    expect(detail.body.attachments[0]).toMatchObject({ filename: "invoice.pdf", index: 0 });
    const attachment = await request("/api/failed-inbox/fin_github/attachments/0");
    expect(attachment.status).toBe(200);
    expect(await attachment.text()).toBe("mock attachment");
    expect(mockState.failedItems.find((item) => item.id === "fin_github")?.status).toBe("read");
  });

  it("preserves nullable alias fixture values", () => {
    const deleted = mockState.aliases.find((alias) => alias.id === "als_deleted");
    expect(deleted?.randomLength).toBeNull();
    expect(deleted?.lastReceivedAt).toBeNull();
  });
});
