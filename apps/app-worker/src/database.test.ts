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
    return {
      bind: (...values: Array<string | number | null>) => statement(sql, values),
      first: async () => sqlite.prepare(sql).get(...args) ?? null,
      all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
      run: async () => ({ meta: { changes: sqlite.prepare(sql).run(...args).changes } }),
    };
  }
  const env = {
    DB: {
      prepare: statement,
      batch: async (statements: ReturnType<typeof statement>[]) => {
        sqlite.exec("BEGIN");
        try {
          const results = [];
          for (const query of statements) results.push(await query.run());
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
