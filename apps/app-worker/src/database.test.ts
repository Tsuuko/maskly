import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "./index.js";
import { subjectSearchText } from "@maskly/shared/subject";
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

it.each(["/api/logs", "/api/failed-inbox"])(
  "searches visible subject text through %s while retaining the original",
  async (path) => {
    const { sqlite, env } = database();
    const subject =
      "【\u202epa\u202c\u2069\u2066\u202elp\u202c\u2069e】ご利用\u200c中のア\u200dカウン\u200bト情報をご\u2060確認ください";
    try {
      sqlite
        .prepare(
          "INSERT INTO receive_logs(id,rcpt_to,alias_status,route_type,result,subject,subject_search) VALUES('visible','a@example.com','unregistered','reject','rejected',?,?)",
        )
        .run(subject, subjectSearchText(subject));
      sqlite
        .prepare(
          "INSERT INTO failed_inbox_items(id,received_at,rcpt_to,alias_status,route_type,subject,subject_search,failed_destinations,r2_key) VALUES('visible','2026-01-01','a@example.com','unregistered','catch_all',?,?,'[]','visible')",
        )
        .run(subject, subjectSearchText(subject));
      for (const term of [
        "Apple",
        "ご利用中のアカウント情報をご確認ください",
        "ＡＰＰＬＥ",
        subject,
      ]) {
        const response = await app.request(`${path}?q=${encodeURIComponent(term)}`, {}, env);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          data: { items: [{ id: "visible", subject }] },
        });
      }
      for (const term of ["missing", "\u200b\u200b"]) {
        const response = await app.request(`${path}?q=${encodeURIComponent(term)}`, {}, env);
        expect(await response.json()).toMatchObject({ data: { items: [] } });
      }
    } finally {
      sqlite.close();
    }
  },
);

it.each(["/api/blocking", "/api/aliases/subject-alias"])(
  "rejects bidi controls before normalizing rules through %s",
  async (path) => {
    const { sqlite, env } = database();
    try {
      sqlite.exec(
        "INSERT INTO aliases(id,local_part,domain,generation_mode,blocked_subject_patterns) VALUES('subject-alias','subject-alias','example.com','manual','[\"apple\"]')",
      );
      for (const pattern of ["\u202eapple\u202c", "\u2066\u2069"]) {
        const response = await app.request(
          path,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ blockedSubjectPatterns: ["apple", pattern] }),
          },
          env,
        );
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ error: { code: "INVALID_BLOCKED_SUBJECT" } });
      }
      expect(
        sqlite
          .prepare("SELECT blocked_subject_patterns FROM aliases WHERE id = 'subject-alias'")
          .get()?.blocked_subject_patterns,
      ).toBe('["apple"]');
    } finally {
      sqlite.close();
    }
  },
);

it("filters alias local parts before pagination without matching destinations or metadata", async () => {
  const { sqlite, env } = database();
  try {
    sqlite.exec(`
      INSERT INTO destinations(id,email,status,last_synced_at)
      VALUES('d','tsuuko@example.com','verified','2026-01-01');
      INSERT INTO aliases(id,local_part,domain,generation_mode,label,site_url,note,status,created_at) VALUES
        ('unrelated','shop','tsuuko.dev','manual','tsuuko','https://tsuuko.dev','tsuuko','active','2026-01-03'),
        ('first','tsuuko','example.com','manual',NULL,NULL,NULL,'active','2026-01-02'),
        ('second','shop_tsuuko','example.com','manual',NULL,NULL,NULL,'active','2026-01-01'),
        ('disabled','tsuuko-disabled','example.com','manual',NULL,NULL,NULL,'disabled','2026-01-04');
      INSERT INTO alias_destinations(alias_id,destination_id) SELECT id,'d' FROM aliases;
    `);
    for (const [page, id] of [
      [1, "first"],
      [2, "second"],
    ] as const) {
      const response = await app.request(
        `/api/aliases?status=active&local_part=%20TSUUKO%20&limit=1&page=${page}`,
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
    for (const search of ["local_part=%20", "q=tsuuko"]) {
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
});
