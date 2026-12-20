import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "./index.js";
import type { Env } from "./types.js";

function database() {
  const sqlite = new DatabaseSync(":memory:");
  const directory = new URL("../../../migrations/", import.meta.url);
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const file of readdirSync(directory)
    .filter((name) => name.endsWith(".sql"))
    .sort())
    sqlite.exec(readFileSync(new URL(file, directory), "utf8"));
  function statement(sql: string, args: Array<string | number | null> = []) {
    const execute = () => ({ meta: { changes: sqlite.prepare(sql).run(...args).changes } });
    return {
      bind: (...values: Array<string | number | null>) => statement(sql, values),
      first: async () => sqlite.prepare(sql).get(...args) ?? null,
      all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
      run: async () => execute(),
      execute,
    };
  }
  const env = {
    DB: {
      prepare: statement,
      batch: async (statements: ReturnType<typeof statement>[]) => {
        sqlite.exec("BEGIN");
        try {
          // D1 batches cannot interleave with other statements or batches.
          const results = statements.map((query) => query.execute());
          sqlite.exec("COMMIT");
          return results;
        } catch (error) {
          sqlite.exec("ROLLBACK");
          throw error;
        }
      },
    },
    EMAIL_WORKER_NAME: "maskly-email",
    CLOUDFLARE_ACCOUNT_ID: "test",
    EMAIL_ROUTING_API_TOKEN: "test",
  } as unknown as Env;
  return { sqlite, env };
}

afterEach(() => vi.unstubAllGlobals());

it.each(["/api/aliases", "/api/logs", "/api/failed-inbox"])(
  "searches long text case-insensitively and treats wildcards literally through %s",
  async (path) => {
    const { sqlite, env } = database();
    const prepare = vi.spyOn(env.DB, "prepare");
    const subject = "MixedCase ご利用\u200c中のア\u200dカウン\u200bト情報をご\u2060確認ください %_";
    try {
      for (const [id, text] of [
        ["match", subject],
        ["other", "unrelated"],
      ] as const) {
        sqlite
          .prepare(
            "INSERT INTO aliases(id,local_part,domain,generation_mode,label) VALUES(?,?,?,'manual',?)",
          )
          .run(id, id, "example.com", text);
        sqlite
          .prepare(
            "INSERT INTO receive_logs(id,rcpt_to,alias_status,route_type,result,subject) VALUES(?,?,'unregistered','reject','rejected',?)",
          )
          .run(id, `${id}@example.com`, text);
        sqlite
          .prepare(
            "INSERT INTO failed_inbox_items(id,received_at,rcpt_to,alias_status,route_type,subject,failed_destinations,r2_key) VALUES(?,'2026-01-01',?,'unregistered','catch_all',?,'[]',?)",
          )
          .run(id, `${id}@example.com`, text, id);
      }
      for (const term of [
        subject,
        "ご利用\u200c中のア\u200dカウン\u200bト情報をご\u2060確認ください",
        "mixedcase",
        "%",
        "_",
      ]) {
        const response = await app.request(
          `${path}?q=${encodeURIComponent(term)}&limit=100`,
          {},
          env,
        );
        expect(response.status).toBe(200);
        const payload = (await response.json()) as { data: { items: Array<{ id: string }> } };
        expect(payload.data.items).toHaveLength(1);
        expect(payload.data.items[0]?.id).toBe("match");
      }
      const response = await app.request(`${path}?q=missing`, {}, env);
      expect(await response.json()).toMatchObject({ data: { items: [] } });
      // Node SQLite has a higher LIKE limit than D1; prevent accidental reintroduction.
      expect(prepare.mock.calls.every(([sql]) => !/\bLIKE\b/i.test(sql))).toBe(true);
    } finally {
      prepare.mockRestore();
      sqlite.close();
    }
  },
);

it("filters alias local parts before pagination without matching destinations or metadata", async () => {
  const { sqlite, env } = database();
  try {
    sqlite.exec(`
      INSERT INTO destinations(id,email,status,last_synced_at)
      VALUES('d','example@other.test','verified','2026-01-01');
      INSERT INTO aliases(id,local_part,domain,generation_mode,label,site_url,note,status,created_at) VALUES
        ('unrelated','shop','example.com','manual','example','https://example.com','example','active','2026-01-03'),
        ('first','example','other.test','manual',NULL,NULL,NULL,'active','2026-01-02'),
        ('second','shop_example','other.test','manual',NULL,NULL,NULL,'active','2026-01-01'),
        ('disabled','example-disabled','other.test','manual',NULL,NULL,NULL,'disabled','2026-01-04');
      INSERT INTO alias_destinations(alias_id,destination_id) SELECT id,'d' FROM aliases;
    `);
    for (const [page, id] of [
      [1, "first"],
      [2, "second"],
    ] as const) {
      const response = await app.request(
        `/api/aliases?status=active&local_part=%20EXAMPLE%20&limit=1&page=${page}`,
        {},
        env,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        data: { items: [{ id }], total: 2, totalPages: 2, page },
      });
    }
    for (const [term, ids] of [
      ["_", ["second"]],
      ["%", []],
      ["missing", []],
    ] as const) {
      const response = await app.request(
        `/api/aliases?local_part=${encodeURIComponent(term)}`,
        {},
        env,
      );
      expect(await response.json()).toMatchObject({
        data: { items: ids.map((id) => ({ id })), total: ids.length },
      });
    }
    for (const search of ["local_part=%20", "q=example"]) {
      const response = await app.request(`/api/aliases?${search}`, {}, env);
      expect(await response.json()).toMatchObject({ data: { total: 3 } });
    }
  } finally {
    sqlite.close();
  }
});

describe("blocked sender domain persistence", () => {
  it.each(["/api/blocking", "/api/settings"])(
    "validates and stores the same canonical domain through %s",
    async (path) => {
      const { sqlite, env } = database();
      const patch = (blockedSenderDomains: string[]) =>
        app.request(
          path,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ blockedSenderDomains }),
          },
          env,
        );
      const stored = () =>
        sqlite.prepare("SELECT blocked_sender_domains FROM settings WHERE id = 1").get()
          ?.blocked_sender_domains;
      try {
        expect(
          (await patch([" @Mail.Example.COM. ", "mail.example.com", "", " \t\n "])).status,
        ).toBe(200);
        expect(stored()).toBe('["mail.example.com"]');
        for (const domain of [
          "example.com..",
          "@@example.com",
          " @Example.COM.. ",
          " @@Example.COM. ",
        ]) {
          const response = await patch([domain]);
          expect(response.status).toBe(400);
          expect(await response.json()).toMatchObject({
            error: { code: "INVALID_BLOCKED_SENDER" },
          });
          expect(stored()).toBe('["mail.example.com"]');
        }
        // Values pre-normalized once by the web UI must still be canonical on disk.
        expect((await patch(["example.com.", "@EXAMPLE.COM", "example.com", ""])).status).toBe(200);
        expect(stored()).toBe('["example.com"]');
        expect((await patch(["", " \t\n "])).status).toBe(200);
        expect(stored()).toBe("[]");
      } finally {
        sqlite.close();
      }
    },
  );
});

describe("blocked recipient activation", () => {
  it("requires a destination before enabling a recipient blocked from the log", async () => {
    const { sqlite, env } = database();
    const request = (path: string, method: string, body: unknown) =>
      app.request(
        path,
        {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
        env,
      );
    try {
      sqlite.exec("INSERT INTO domains(id,domain,is_default) VALUES('domain','example.com',1)");
      expect(
        (await request("/api/logs/blocked-recipient", "POST", { rcptTo: "spam@example.com" }))
          .status,
      ).toBe(204);
      const id = sqlite.prepare("SELECT id FROM aliases WHERE local_part = 'spam'").get()?.id;
      if (typeof id !== "string") throw new Error("Blocked alias missing");
      const path = `/api/aliases/${id}`;
      for (const body of [{ status: "active" }, { status: "active", destinationIds: [] }]) {
        const response = await request(path, "PATCH", body);
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ error: { code: "DESTINATION_REQUIRED" } });
        expect(sqlite.prepare("SELECT status FROM aliases WHERE id = ?").get(id)?.status).toBe(
          "disabled",
        );
      }
      sqlite.exec(
        "INSERT INTO destinations(id,email,status,last_synced_at) VALUES('d','owner@example.com','verified','2026-01-01')",
      );
      expect(
        (await request(path, "PATCH", { status: "active", destinationIds: ["d"] })).status,
      ).toBe(200);
      expect((await request(path, "PATCH", { status: "disabled" })).status).toBe(200);
      expect((await request(path, "PATCH", { status: "active" })).status).toBe(200);
      expect(
        sqlite.prepare("SELECT destination_id FROM alias_destinations WHERE alias_id = ?").all(id),
      ).toHaveLength(1);
    } finally {
      sqlite.close();
    }
  });
});

describe("atomic domain changes", () => {
  it("retains one domain and one default during concurrent deletes", async () => {
    const { sqlite, env } = database();
    try {
      sqlite.exec(
        "INSERT INTO domains(id,domain,is_default) VALUES('a','a.example.com',1),('b','b.example.com',0)",
      );
      const responses = await Promise.all(
        ["a", "b"].map(async (id) => app.request(`/api/domains/${id}`, { method: "DELETE" }, env)),
      );
      expect(responses.map((response) => response.status).sort((a, b) => a - b)).toEqual([
        200, 400,
      ]);
      expect(
        sqlite.prepare("SELECT COUNT(*) AS total, SUM(is_default) AS defaults FROM domains").get(),
      ).toMatchObject({ total: 1, defaults: 1 });
    } finally {
      sqlite.close();
    }
  });

  it.each([
    ["DELETE", "a", "PATCH", "b"],
    ["PATCH", "b", "DELETE", "b"],
    ["DELETE", "b", "PATCH", "b"],
    ["PATCH", "b", "PATCH", "c"],
  ])("keeps a single default during %s %s / %s %s", async (method, id, otherMethod, otherId) => {
    const { sqlite, env } = database();
    try {
      sqlite.exec(
        "INSERT INTO domains(id,domain,is_default) VALUES('a','a.example.com',1),('b','b.example.com',0),('c','c.example.com',0)",
      );
      const request = (method: string, id: string) =>
        app.request(
          `/api/domains/${id}`,
          {
            method,
            headers: { "Content-Type": "application/json" },
            ...(method === "PATCH" ? { body: JSON.stringify({ isDefault: true }) } : {}),
          },
          env,
        );
      const responses = await Promise.all([request(method, id), request(otherMethod, otherId)]);
      expect(responses.every((response) => [200, 404].includes(response.status))).toBe(true);
      expect(
        sqlite.prepare("SELECT SUM(is_default) AS defaults FROM domains").get()?.defaults,
      ).toBe(1);
      expect((await request("PATCH", "missing")).status).toBe(404);
      expect(
        sqlite.prepare("SELECT SUM(is_default) AS defaults FROM domains").get()?.defaults,
      ).toBe(1);
    } finally {
      sqlite.close();
    }
  });
});

describe("partial settings updates", () => {
  it.each([
    [
      "/api/settings",
      { defaultRandomLength: 15 },
      "/api/settings",
      { defaultIncrementalPrefix: true },
    ],
    [
      "/api/blocking",
      { blockedSenderAddresses: ["a@example.com"] },
      "/api/blocking",
      { blockedSenderDomains: ["example.net"] },
    ],
    [
      "/api/settings",
      { blockedSenderDomains: ["example.net"] },
      "/api/blocking",
      { blockedSenderAddresses: ["a@example.com"], allBlockedSubjectPatterns: ["newsletter"] },
    ],
  ])(
    "preserves concurrent PATCH fields across %s and %s",
    async (path, body, otherPath, otherBody) => {
      const { sqlite, env } = database();
      try {
        const patch = (url: string, value: unknown) =>
          app.request(
            url,
            {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(value),
            },
            env,
          );
        const responses = await Promise.all([patch(path, body), patch(otherPath, otherBody)]);
        expect(responses.map((response) => response.status)).toEqual([200, 200]);
        const row = sqlite.prepare("SELECT * FROM settings WHERE id = 1").get();
        if (path === "/api/settings" && "defaultRandomLength" in body) {
          expect(row?.default_random_length).toBe(15);
          expect(row?.default_incremental_prefix).toBe(1);
        } else {
          expect(row?.blocked_sender_addresses).toBe('["a@example.com"]');
          expect(row?.blocked_sender_domains).toBe('["example.net"]');
        }
        if ("allBlockedSubjectPatterns" in otherBody)
          expect(row?.all_blocked_subject_patterns).toBe('["newsletter"]');
        const before = { ...row };
        expect((await patch(path, { "unknown_column = 0 --": true })).status).toBe(200);
        expect(sqlite.prepare("SELECT * FROM settings WHERE id = 1").get()).toMatchObject({
          ...before,
          updated_at: expect.any(String),
        });
      } finally {
        sqlite.close();
      }
    },
  );
});
describe("domain sync defaults", () => {
  it("sets the first default, preserves an existing default, and repairs a missing default", async () => {
    const { sqlite, env } = database();
    vi.stubGlobal("fetch", async (url: URL | string) =>
      Response.json({
        success: true,
        result: String(url).includes("/zones?")
          ? [{ id: "zone", name: "example.com" }]
          : { enabled: true, actions: [{ type: "worker", value: ["maskly-email"] }] },
      }),
    );
    try {
      const sync = () => app.request("/api/domains/sync", { method: "POST" }, env);
      expect((await sync()).status).toBe(200);
      expect(sqlite.prepare("SELECT domain FROM domains WHERE is_default = 1").get()?.domain).toBe(
        "example.com",
      );
      sqlite.exec(
        "INSERT INTO destinations(id,email,status,last_synced_at) VALUES('d','owner@example.com','verified','2026-01-01')",
      );
      const created = await app.request(
        "/api/aliases",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            generationMode: "manual",
            localPart: "shop",
            destinationIds: ["d"],
          }),
        },
        env,
      );
      expect(created.status).toBe(201);
      sqlite.exec(
        "UPDATE domains SET is_default = 0; INSERT INTO domains(id,domain,is_default) VALUES('custom','custom.example.com',1)",
      );
      expect((await sync()).status).toBe(200);
      expect(sqlite.prepare("SELECT domain FROM domains WHERE is_default = 1").get()?.domain).toBe(
        "custom.example.com",
      );
      sqlite.exec("UPDATE domains SET is_default = 0");
      expect((await sync()).status).toBe(200);
      expect(
        sqlite.prepare("SELECT COUNT(*) AS count FROM domains WHERE is_default = 1").get()?.count,
      ).toBe(1);
    } finally {
      sqlite.close();
    }
  });
  it("marks manually added domains as unverified until Cloudflare sync confirms them", async () => {
    const { sqlite, env } = database();
    try {
      const created = await app.request(
        "/api/domains",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ domain: "manual.example.com" }),
        },
        env,
      );
      expect(created.status).toBe(201);
      expect(sqlite.prepare("SELECT domain, is_default, verified FROM domains").get()).toEqual({
        domain: "manual.example.com",
        is_default: 1,
        verified: 0,
      });
    } finally {
      sqlite.close();
    }
  });
});

function routeFixture() {
  const { sqlite, env } = database();
  sqlite.exec(`
    INSERT INTO domains(id,domain,is_default) VALUES('main','example.test',1),('alt','example.com',0);
    INSERT INTO destinations(id,email,status,last_synced_at) VALUES('d','owner@example.test','verified','2026-01-01');
    UPDATE settings SET default_destination_id='d', default_incremental_prefix=1, default_site_random_length=6, default_random_length=10;
  `);
  const request = (path: string, method = "GET", body?: unknown) =>
    app.request(
      "/api" + path,
      {
        method,
        ...(body === undefined
          ? {}
          : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
      },
      env,
    );
  async function data(path: string, method = "GET", body?: unknown, status = 200) {
    const response = await request(path, method, body);
    const payload = (await response.json()) as { data: unknown };
    expect(response.status, JSON.stringify(payload)).toBe(status);
    return payload.data;
  }
  async function error(path: string, method: string, body: unknown, code: string, status = 400) {
    const response = await request(path, method, body);
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ data: null, error: { code } });
  }
  return { sqlite, env, request, data, error };
}

describe("extension and alias lifecycle", () => {
  const siteUrl = "https://shop.example.com/orders";
  const site = "/extension/site?url=https://www.example.com";
  const aliases = "/extension/aliases";
  it("shares defaults and active aliases across subdomains and honors explicit generation options", async ({
    onTestFinished,
  }) => {
    const { sqlite, data, request } = routeFixture();
    onTestFinished(() => sqlite.close());
    expect(await data(site)).toMatchObject({
      siteKey: "example.com",
      siteLabel: "example",
      aliases: [],
      nextNumber: 1,
      domains: ["example.test", "example.com"],
      defaultIncrementalPrefix: true,
      defaults: { default_random_length: 10, default_site_random_length: 6 },
    });
    const created = (await data(aliases, "POST", { siteUrl }, 201)) as { id: string };
    expect(created).toMatchObject({
      label: "example",
      siteKey: "example.com",
      domain: "example.test",
      generationMode: "site_random",
      randomLength: 6,
      destinationIds: ["d"],
    });
    const random = (await data(
      aliases,
      "POST",
      { siteUrl, generationMode: "random", domain: "EXAMPLE.COM" },
      201,
    )) as { id: string };
    expect(random).toMatchObject({
      domain: "example.com",
      randomLength: 10,
      generationMode: "random",
      localPart: expect.stringMatching(/^[a-z0-9]{10}$/),
    });
    await data(aliases + "/" + random.id, "PATCH", { status: "disabled" });
    await data(
      aliases,
      "POST",
      { siteUrl: "https://example.test", randomLength: 8, incrementalPrefix: false },
      201,
    );
    await data(aliases + "/" + created.id, "PATCH", { label: "Orders" });
    expect(await data(site)).toMatchObject({
      aliases: [{ id: created.id, label: "Orders" }],
      nextNumber: 2,
    });
    expect((await request(aliases + "/" + created.id, "DELETE")).status).toBe(204);
    expect(await data(site)).toMatchObject({ aliases: [], nextNumber: 2 });
  });

  it("rejects invalid extension requests without creating aliases or consuming numbers", async ({
    onTestFinished,
  }) => {
    const { sqlite, error } = routeFixture();
    onTestFinished(() => sqlite.close());
    await error("/extension/site", "GET", undefined, "URL_REQUIRED");
    await error("/extension/site?url=bad", "GET", undefined, "INVALID_URL");
    await error(aliases, "POST", {}, "URL_REQUIRED");
    await error(aliases, "POST", { siteUrl: "bad" }, "INVALID_LOCAL_PART");
    await error(aliases, "POST", { siteUrl, domain: "bad domain" }, "INVALID_DOMAIN");
    await error(aliases, "POST", { siteUrl, domain: "other.example.test" }, "UNKNOWN_DOMAIN");
    await error(aliases, "POST", { siteUrl, randomLength: 3 }, "INVALID_RANDOM_LENGTH");
    await error(aliases + "/missing", "PATCH", { label: "new" }, "ALIAS_NOT_FOUND", 404);
    await error(aliases + "/missing", "DELETE", undefined, "ALIAS_NOT_FOUND", 404);
    sqlite.exec("UPDATE destinations SET status='pending'");
    await error(aliases, "POST", { siteUrl }, "DEFAULT_DESTINATION_UNAVAILABLE");
    sqlite.exec("DELETE FROM settings");
    await error(aliases, "POST", { siteUrl }, "DEFAULT_DESTINATION_UNAVAILABLE");
    await error(site, "GET", undefined, "SETTINGS_MISSING", 500);
    expect(sqlite.prepare("SELECT * FROM aliases").all()).toEqual([]);
    expect(sqlite.prepare("SELECT * FROM alias_generation_counters").all()).toEqual([]);
  });

  it("returns reserved numbers when alias creation fails validation or runs out of random length", async ({
    onTestFinished,
  }) => {
    const { sqlite, error } = routeFixture();
    onTestFinished(() => sqlite.close());
    await error(
      "/aliases",
      "POST",
      {
        generationMode: "site_random",
        siteName: "!!!",
        incrementalPrefix: true,
        destinationIds: ["d"],
      },
      "INVALID_LOCAL_PART",
    );
    expect(sqlite.prepare("SELECT * FROM alias_generation_counters").all()).toEqual([]);
    sqlite.exec(
      "INSERT INTO alias_generation_counters(site_key, next_number, updated_at) VALUES('shop', 10000, '2026-01-01')",
    );
    await error(
      "/aliases",
      "POST",
      {
        generationMode: "site_random",
        siteName: "shop",
        randomLength: 4,
        incrementalPrefix: true,
        destinationIds: ["d"],
      },
      "ALIAS_GENERATION_FAILED",
      409,
    );
    expect(
      sqlite
        .prepare("SELECT next_number FROM alias_generation_counters WHERE site_key = 'shop'")
        .get(),
    ).toEqual({ next_number: 10000 });
  });

  it("advances the number when a generated alias collides with an existing one", async ({
    onTestFinished,
  }) => {
    const { sqlite, data } = routeFixture();
    onTestFinished(() => sqlite.close());
    sqlite.exec(`
      INSERT INTO aliases(id,local_part,domain,generation_mode,status,created_at,updated_at)
        VALUES('existing','shop-1000','example.test','manual','active','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
      INSERT INTO alias_generation_counters(site_key,next_number,updated_at)
        VALUES('shop',1000,'2026-01-01T00:00:00.000Z');`);
    const created = (await data(
      "/aliases",
      "POST",
      {
        generationMode: "site_random",
        siteName: "shop",
        randomLength: 4,
        incrementalPrefix: true,
        destinationIds: ["d"],
      },
      201,
    )) as { localPart: string };
    expect(created.localPart).toBe("shop-1001");
    expect(
      sqlite
        .prepare("SELECT next_number FROM alias_generation_counters WHERE site_key = 'shop'")
        .get(),
    ).toEqual({ next_number: 1002 });
  });

  it("restores deleted aliases and retires a counter only when the last alias is purged", async ({
    onTestFinished,
  }) => {
    const { sqlite, data, error, request } = routeFixture();
    onTestFinished(() => sqlite.close());
    const create = async () =>
      ((await data(aliases, "POST", { siteUrl }, 201)) as { id: string }).id;
    const first = "/aliases/" + (await create());
    const numbering = "/aliases/numbering";
    await error(first + "/permanent", "DELETE", undefined, "ALIAS_NOT_DELETED", 409);
    await error(numbering + "/unknown.test", "PATCH", { nextNumber: 2 }, "SITE_NOT_FOUND", 404);
    await error(numbering + "/example.com", "PATCH", { nextNumber: 1.5 }, "INVALID_NUMBER");
    expect(await data(numbering + "/example.com", "PATCH", { nextNumber: 42 })).toMatchObject({
      aliasCount: 1,
      nextNumber: 42,
    });
    const second = "/aliases/" + (await create());
    expect(await data(numbering + "?q=EXAMPLE")).toMatchObject({
      total: 1,
      items: [{ siteKey: "example.com", nextNumber: 43, aliasCount: 2 }],
    });
    expect((await request(first, "DELETE")).status).toBe(204);
    expect(await data(first)).toMatchObject({ status: "deleted", deletedAt: expect.any(String) });
    expect(await data(first, "PATCH", { status: "active" })).toMatchObject({
      status: "active",
      deletedAt: null,
      destinationIds: ["d"],
    });
    for (const path of [first, second]) {
      expect((await request(path, "DELETE")).status).toBe(204);
      expect((await request(path + "/permanent", "DELETE")).status).toBe(204);
      await error(path, "GET", undefined, "ALIAS_NOT_FOUND", 404);
      expect(await data(site)).toMatchObject({ nextNumber: path === first ? 43 : 1 });
    }
    expect(await data(numbering)).toMatchObject({ total: 0, items: [] });
  });

  it("links siteName-only incremental aliases to their numbering counter and cleans it up on purge", async ({
    onTestFinished,
  }) => {
    const { sqlite, data, request } = routeFixture();
    onTestFinished(() => sqlite.close());
    const created = (await data(
      "/aliases",
      "POST",
      {
        generationMode: "site_random",
        siteName: "shop",
        incrementalPrefix: true,
        destinationIds: ["d"],
      },
      201,
    )) as { id: string; siteKey: string | null };
    expect(created.siteKey).toBe("shop");
    expect(await data("/aliases/numbering")).toMatchObject({
      total: 1,
      items: [{ siteKey: "shop", nextNumber: 2, aliasCount: 1 }],
    });
    expect((await request(`/aliases/${created.id}`, "DELETE")).status).toBe(204);
    expect((await request(`/aliases/${created.id}/permanent`, "DELETE")).status).toBe(204);
    expect(await data("/aliases/numbering")).toMatchObject({ total: 0, items: [] });
  });

  it("rejects reactivating an alias when none of its destinations remain verified", async ({
    onTestFinished,
  }) => {
    const { sqlite, data, error } = routeFixture();
    onTestFinished(() => sqlite.close());
    sqlite.exec(`INSERT INTO destinations(id,email,status,last_synced_at) VALUES
    ('d2','backup@example.test','verified','2026-01-01');
    INSERT INTO aliases(id,local_part,domain,generation_mode,status) VALUES
    ('als_unavail','old','example.test','manual','disabled');
    INSERT INTO alias_destinations(alias_id,destination_id) VALUES('als_unavail','d');`);
    sqlite.exec("UPDATE destinations SET status = 'unavailable' WHERE id = 'd'");
    await error("/aliases/als_unavail", "PATCH", { status: "active" }, "DESTINATION_NOT_VERIFIED");
    sqlite.exec(
      "INSERT INTO alias_destinations(alias_id,destination_id) VALUES('als_unavail','d2')",
    );
    expect(await data("/aliases/als_unavail", "PATCH", { status: "active" })).toMatchObject({
      status: "active",
    });
  });

  it("updates aliases.updated_at when PATCH changes only destinationIds", async ({
    onTestFinished,
  }) => {
    const { sqlite, data } = routeFixture();
    onTestFinished(() => sqlite.close());
    sqlite.exec(`INSERT INTO destinations(id,email,status,last_synced_at) VALUES
    ('d2','backup@example.test','verified','2026-01-01');
    INSERT INTO aliases(id,local_part,domain,generation_mode,status,created_at,updated_at) VALUES
    ('als_dst','dst','example.test','manual','active','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z');
    INSERT INTO alias_destinations(alias_id,destination_id) VALUES('als_dst','d');`);
    const updated = (await data("/aliases/als_dst", "PATCH", {
      destinationIds: ["d2"],
    })) as { destinationIds: string[]; updatedAt: string };
    expect(updated.destinationIds).toEqual(["d2"]);
    expect(updated.updatedAt).not.toBe("2026-01-01T00:00:00.000Z");
  });

  it("exports quoted CSV and filters the unwrapped JSON by status", async ({ onTestFinished }) => {
    const { sqlite, request, error } = routeFixture();
    onTestFinished(() => sqlite.close());
    sqlite.exec(`INSERT INTO aliases(id,local_part,domain,generation_mode,label,status) VALUES
    ('one','one','example.test','manual','Shop, "A"','active'),
    ('two','two','example.test','manual',NULL,'deleted'),
    ('three','three','example.test','manual','=SUM(A1)','active');
    UPDATE aliases SET created_at='2025-01-01T00:00:00.000Z' WHERE id='three';
    INSERT INTO alias_destinations(alias_id,destination_id) VALUES('one','d');`);
    const csv = await request("/aliases/export?format=csv&status=active");
    expect(csv.headers.get("Content-Disposition")).toContain("maskly-aliases.csv");
    const lines = (await csv.text()).split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('"one@example.test","Shop, ""A""","","active","owner@example.test"');
    expect(lines[2]).toContain('"\'=SUM(A1)"');
    const json = await request("/aliases/export?status=deleted");
    expect(json.headers.get("Content-Disposition")).toContain("maskly-aliases.json");
    expect(await json.json()).toMatchObject([{ id: "two", status: "deleted" }]);
    await error("/aliases/export?status=bad", "GET", undefined, "INVALID_STATUS");
  });
});

describe("settings and destination sync", () => {
  it("round-trips defaults, validates partial patches atomically and allows clearing a destination", async ({
    onTestFinished,
  }) => {
    const { sqlite, data, error, env } = routeFixture();
    onTestFinished(() => sqlite.close());
    env.EMAIL_WORKER_NAME = "custom-maskly-email";
    const defaults = {
      defaultGenerationMode: "random",
      defaultSiteRandomLength: 4,
      defaultRandomLength: 32,
      defaultIncrementalPrefix: false,
      defaultDestinationId: "d",
      catchAllDestinationIds: ["d"],
    };
    expect(await data("/settings", "PATCH", defaults)).toEqual({ updated: true });
    const saved = await data("/settings");
    expect(saved).toMatchObject({
      ...defaults,
      emailWorkerMetricsUrl:
        "https://dash.cloudflare.com/test/workers/services/view/custom-maskly-email/production/metrics",
      domains: [
        { domain: "example.test", isDefault: true },
        { domain: "example.com", isDefault: false },
      ],
      destinations: [{ id: "d", status: "verified" }],
    });
    for (const [invalid, code] of [
      [{ defaultGenerationMode: "unknown" }, "INVALID_GENERATION_MODE"],
      [{ defaultSiteRandomLength: 3 }, "INVALID_RANDOM_LENGTH"],
      [{ defaultRandomLength: 33 }, "INVALID_RANDOM_LENGTH"],
      [{ defaultRandomLength: "8" }, "INVALID_RANDOM_LENGTH"],
      [{ defaultIncrementalPrefix: 1 }, "INVALID_INPUT"],
      [{ blockedSenderAddresses: [null] }, "INVALID_INPUT"],
      [{ catchAllDestinationIds: ["d", "missing"] }, "DESTINATION_NOT_VERIFIED"],
      [
        {
          catchAllDestinationIds: Array.from({ length: 101 }, (_, index) => `d${index}`),
        },
        "TOO_MANY_DESTINATIONS",
      ],
    ] as const)
      await error("/settings", "PATCH", { defaultDestinationId: null, ...invalid }, code);
    expect(await data("/settings")).toEqual(saved);
    await data("/settings", "PATCH", { defaultDestinationId: null });
    expect(await data("/settings")).toMatchObject({ ...defaults, defaultDestinationId: null });
    sqlite.exec("DELETE FROM settings");
    await error("/settings", "GET", undefined, "SETTINGS_MISSING", 500);
    await error("/settings", "PATCH", {}, "SETTINGS_MISSING", 500);
  });
  it("syncs destination statuses and preserves them when Cloudflare rejects an empty token", async ({
    onTestFinished,
  }) => {
    const { sqlite, data, error, env } = routeFixture();
    onTestFinished(() => sqlite.close());
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          success: true,
          result: [
            { id: "a", email: "A@example.test", verified: "2026-01-01" },
            { id: "b", email: "b@example.test", verified: null },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ success: false, errors: [{ message: "Unauthorized" }] }, { status: 401 }),
      );
    vi.stubGlobal("fetch", fetcher);
    const sync = (await data("/destinations/sync", "POST")) as { syncedAt: string };
    expect(sync).toMatchObject({ count: 2, syncedAt: expect.any(String) });
    const saved = await data("/settings");
    expect(saved).toMatchObject({
      lastDestinationSyncAt: sync.syncedAt,
      destinations: [
        { email: "a@example.test", status: "verified" },
        { email: "b@example.test", status: "pending" },
        { id: "d", status: "unavailable" },
      ],
    });
    env.EMAIL_ROUTING_API_TOKEN = "";
    await error("/destinations/sync", "POST", undefined, "DESTINATION_SYNC_FAILED", 500);
    expect(await data("/settings")).toEqual(saved);
  });
});

describe("failed mail storage", () => {
  const path = "/failed-inbox/mail";
  const raw = [
    "Subject: Order",
    "MIME-Version: 1.0",
    "Content-Type: multipart/mixed; boundary=part",
    "",
    "--part",
    "Content-Type: text/html",
    "",
    '<p>Order</p><script>bad()</script><img src="https://example.test/pixel">',
    "--part",
    "Content-Type: text/plain",
    "Content-Disposition: attachment; filename=order.txt",
    "Content-Transfer-Encoding: base64",
    "",
    "SGVsbG8=",
    "--part--",
    "",
  ].join("\r\n");
  function mailFixture() {
    const fixture = routeFixture();
    fixture.sqlite
      .exec(`INSERT INTO failed_inbox_items(id,received_at,rcpt_to,alias_status,route_type,failed_destinations,r2_key)
    VALUES('mail','2026-01-02T03:04:05.000Z','shop@example.test','unregistered','catch_all','[]','failed/mail')`);
    const stored = new Map<string, string>();
    const bucket = {
      get: vi.fn(async (key: string) => {
        if (key === "failed/mail")
          return { body: raw, arrayBuffer: async () => new TextEncoder().encode(raw).buffer };
        const value = stored.get(key);
        return value === undefined ? null : { json: async () => JSON.parse(value) };
      }),
      put: vi.fn(async (key: string, value: unknown) => {
        if (typeof value === "string") stored.set(key, value);
      }),
      delete: vi.fn(),
      list: vi.fn(),
    };
    fixture.env.FAILED_MAILS = bucket as unknown as R2Bucket;
    return { ...fixture, bucket };
  }
  it("parses and sanitizes MIME, marks unread as read and keeps archived mail archived", async ({
    onTestFinished,
  }) => {
    const { sqlite, data, error, env, bucket } = mailFixture();
    onTestFinished(() => sqlite.close());
    const response = await app.request("/api" + path, {}, env);
    expect(response.status).toBe(200);
    const { data: detail } = (await response.json()) as { data: { body: { html: string } } };
    // Only the sanitized body is cached; attachments are cached when requested.
    expect(bucket.put).toHaveBeenCalledTimes(1);
    expect(bucket.put).toHaveBeenCalledWith(
      "failed/mail.attachments/body-v1.json",
      expect.any(String),
      { httpMetadata: { contentType: "application/json" } },
    );
    expect(detail).toMatchObject({
      status: "read",
      body: {
        hasExternalImages: true,
        attachments: [{ index: 0, filename: "order.txt", size: 5, mimeType: "text/plain" }],
      },
    });
    expect(detail.body.html).toContain("data-external-src");
    expect(detail.body.html).not.toContain("<script");
    expect(await data("/failed-inbox?status=read")).toMatchObject({
      total: 1,
      items: [{ id: "mail" }],
    });
    await error(path, "PATCH", { status: "deleted" }, "INVALID_STATUS");
    expect(await data(path, "PATCH", { status: "archived" })).toEqual({ updated: true });
    expect(await data(path)).toMatchObject({ status: "archived" });
    expect(await data("/failed-inbox?status=read")).toMatchObject({ total: 0, items: [] });
  });

  it("reuses the cached sanitized body on later views", async ({ onTestFinished }) => {
    const { sqlite, data, bucket } = mailFixture();
    onTestFinished(() => sqlite.close());
    await data(path);
    const rawReads = () => bucket.get.mock.calls.filter(([key]) => key === "failed/mail").length;
    expect(rawReads()).toBe(1);
    const puts = bucket.put.mock.calls.length;
    const second = (await data(path)) as { body: { html: string } };
    expect(second.body.html).toContain("data-external-src");
    expect(rawReads()).toBe(1);
    expect(bucket.put).toHaveBeenCalledTimes(puts);
  });
  it("does not overwrite a concurrent archive when marking an unread item read", async ({
    onTestFinished,
  }) => {
    const { sqlite, data, bucket } = mailFixture();
    onTestFinished(() => sqlite.close());
    bucket.get.mockImplementationOnce(async () => {
      sqlite.exec("UPDATE failed_inbox_items SET status = 'archived' WHERE id = 'mail'");
      return { body: raw, arrayBuffer: async () => new TextEncoder().encode(raw).buffer };
    });
    await data(path);
    expect(sqlite.prepare("SELECT status FROM failed_inbox_items WHERE id = 'mail'").get()).toEqual(
      { status: "archived" },
    );
  });
  it("returns the original MIME and caches decoded attachments without rendering text inline", async ({
    onTestFinished,
  }) => {
    const { sqlite, request, bucket, error } = mailFixture();
    onTestFinished(() => sqlite.close());
    const message = await request(path + "/raw");
    expect(message.headers.get("Content-Type")).toBe("message/rfc822");
    expect(message.headers.get("Content-Disposition")).toContain(
      "failed-mail-20260102030405-mail.eml",
    );
    expect(await message.text()).toBe(raw);
    const file = await request(path + "/attachments/0?inline=1");
    expect(file.headers.get("Content-Disposition")).toMatch(/^attachment; filename="order.txt"/);
    expect(file.headers.get("Content-Length")).toBe("5");
    expect(await file.text()).toBe("Hello");
    expect(bucket.put).toHaveBeenCalledWith("failed/mail.attachments/0", expect.any(ArrayBuffer), {
      httpMetadata: { contentType: "text/plain" },
      customMetadata: { filename: "order.txt" },
    });
    await error(path + "/attachments/-1", "GET", undefined, "INVALID_ATTACHMENT");
    await error(path + "/attachments/1", "GET", undefined, "ATTACHMENT_NOT_FOUND", 404);
    bucket.get.mockResolvedValue(null);
    for (const suffix of ["", "/raw", "/attachments/0"])
      await error(path + suffix, "GET", undefined, "RAW_MAIL_NOT_FOUND", 404);
    expect(sqlite.prepare("SELECT status FROM failed_inbox_items").get()?.status).toBe("unread");
  });
  it("removes every cache page and rejects subsequent reads and mutations", async ({
    onTestFinished,
  }) => {
    const { sqlite, request, data, error, bucket } = mailFixture();
    onTestFinished(() => sqlite.close());
    const prefix = "failed/mail.attachments/";
    bucket.list
      .mockResolvedValueOnce({ objects: [{ key: prefix + "0" }], truncated: true, cursor: "more" })
      .mockResolvedValueOnce({ objects: [{ key: prefix + "1" }], truncated: false });
    expect((await request(path, "DELETE")).status).toBe(204);
    expect(bucket.list.mock.calls).toEqual([[{ prefix }], [{ prefix, cursor: "more" }]]);
    expect(bucket.delete.mock.calls).toEqual([["failed/mail"], [[prefix + "0"]], [[prefix + "1"]]]);
    expect(await data("/failed-inbox")).toMatchObject({ total: 0 });
    for (const method of ["GET", "DELETE", "PATCH"])
      await error(
        path,
        method,
        method === "PATCH" ? { status: "read" } : undefined,
        "FAILED_ITEM_NOT_FOUND",
        404,
      );
    expect(bucket.get).not.toHaveBeenCalled();
  });
});
