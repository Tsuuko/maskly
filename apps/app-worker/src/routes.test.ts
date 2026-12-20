import { describe, expect, it, vi } from "vitest";
import { app } from "./index.js";
import type { AliasRow, LogRow } from "./mappers.js";
import type { Env } from "./types.js";

// Route-level smoke tests. D1 is stubbed at the statement boundary: the
// resolver maps SQL fragments to rows/results (or throws to simulate D1
// failures); `queries` records what actually ran.

type Query = { sql: string; bindings: unknown[]; method: "first" | "all" | "run" };
type Statement = {
  bind: (...args: unknown[]) => Statement;
  first: () => Promise<unknown>;
  all: () => Promise<{ results: unknown[] }>;
  run: () => Promise<unknown>;
};

function stubD1(resolve: (query: Query) => unknown) {
  const queries: Query[] = [];
  const statement = (sql: string, bindings: unknown[]): Statement => {
    const exec = async (method: Query["method"]) => {
      const query = { sql, bindings, method };
      queries.push(query);
      const result = resolve(query);
      if (result instanceof Error) throw result;
      return result;
    };
    return {
      bind: (...args: unknown[]) => statement(sql, args),
      first: () => exec("first"),
      all: async () => ({ results: ((await exec("all")) as unknown[]) ?? [] }),
      run: async () => (await exec("run")) ?? { meta: { changes: 1 } },
    };
  };
  const db = {
    prepare: (sql: string) => statement(sql, []),
    batch: async (statements: Statement[]) => {
      const results: unknown[] = [];
      for (const s of statements) results.push(await s.run());
      return results;
    },
  };
  return { db: db as unknown as D1Database, queries };
}

const aliasRow = (over: Partial<AliasRow> = {}): AliasRow => ({
  id: "als_1",
  local_part: "foo",
  domain: "maskly.example",
  label: null,
  site_url: null,
  site_key: null,
  note: null,
  status: "active",
  generation_mode: "manual",
  random_length: null,
  created_at: "2026-08-01T00:00:00.000Z",
  updated_at: "2026-08-01T00:00:00.000Z",
  deleted_at: null,
  last_received_at: null,
  receive_count: 0,
  blocked_subject_patterns: "[]",
  destinations_json: "[]",
  ...over,
});

function makeEnv(db: D1Database): Env {
  return {
    DB: db,
    FAILED_MAILS: {} as R2Bucket,
    ASSETS: { fetch: async () => new Response("asset") } as unknown as Fetcher,
    CLOUDFLARE_ACCOUNT_ID: "acct",
    EMAIL_ROUTING_API_TOKEN: "token",
    EMAIL_WORKER_NAME: "maskly-email",
  };
}

const json = (res: Response) =>
  res.json() as Promise<{ data: unknown; error: { code: string } | null }>;

describe("GET /api/aliases", () => {
  it("returns the paged envelope and filters by status", async () => {
    const { db, queries } = stubD1(({ sql }) => {
      if (sql.includes("SELECT COUNT(*)")) return { count: 1 };
      if (sql.startsWith("SELECT a.*, COALESCE")) return [aliasRow()];
      return null;
    });

    const res = await app.request("/api/aliases?status=active,disabled", {}, makeEnv(db));
    expect(res.status).toBe(200);
    const payload = await json(res);
    expect(payload.error).toBeNull();
    expect(payload.data).toMatchObject({
      items: [{ id: "als_1", fullAddress: "foo@maskly.example" }],
    });

    const select = queries.find(
      ({ sql, method }) => method === "all" && sql.includes("LIMIT ? OFFSET ?"),
    );
    expect(select?.bindings).toEqual(["active", "disabled", 50, 0]);
  });
});

describe("PATCH /api/blocking", () => {
  it("persists all-mail subject patterns separately from unregistered patterns", async () => {
    const { db, queries } = stubD1(({ sql }) => {
      if (sql.includes("FROM settings WHERE id = 1")) {
        return {
          blocked_sender_addresses: "[]",
          blocked_sender_domains: "[]",
          blocked_subject_patterns: '["catch-all"]',
          all_blocked_subject_patterns: "[]",
        };
      }
      return null;
    });
    const res = await app.request(
      "/api/blocking",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ allBlockedSubjectPatterns: [" Newsletter ", "newsletter"] }),
      },
      makeEnv(db),
    );
    expect(res.status).toBe(200);
    const update = queries.find(({ sql }) => sql.startsWith("UPDATE settings SET"));
    expect(update?.bindings).toContain('["newsletter"]');
    expect(update?.sql).not.toContain(" blocked_subject_patterns =");
  });
});

describe("GET /api/logs", () => {
  const logRow = (over: Partial<LogRow> = {}): LogRow => ({
    id: "log_1",
    received_at: "2026-08-29T00:00:00.000Z",
    alias_id: null,
    rcpt_to: "blocked@maskly.example",
    alias_status: "unregistered",
    route_type: "catch_all",
    result: "catch_all_forwarded",
    mail_from: null,
    header_from: null,
    subject: null,
    message_id: null,
    raw_size: null,
    delivery_results: "[]",
    error_reason: null,
    ...over,
  });

  it("attaches currentAliasStatus without touching the historical alias_status", async () => {
    const { db } = stubD1(({ sql }) => {
      if (sql.startsWith("SELECT status, local_part, domain"))
        return [
          { status: "disabled", local_part: "blocked", domain: "maskly.example" },
          { status: "active", local_part: "created", domain: "maskly.example" },
        ];
      if (sql.includes("SELECT COUNT(*)")) return { count: 2 };
      return [logRow(), logRow({ id: "log_2", rcpt_to: "created@maskly.example" })];
    });

    const res = await app.request("/api/logs", {}, makeEnv(db));
    expect(res.status).toBe(200);
    const { data } = (await json(res)) as {
      data: { items: Array<{ aliasStatus: string; currentAliasStatus: string | null }> };
    };
    expect(data.items.map((log) => log.aliasStatus)).toEqual(["unregistered", "unregistered"]);
    expect(data.items.map((log) => log.currentAliasStatus)).toEqual(["disabled", "active"]);
  });

  it("keeps currentAliasStatus null when no live alias exists", async () => {
    const { db } = stubD1(({ sql }) => {
      if (sql.startsWith("SELECT status, local_part, domain")) return [];
      if (sql.includes("SELECT COUNT(*)")) return { count: 1 };
      return [logRow()];
    });

    const res = await app.request("/api/logs", {}, makeEnv(db));
    expect(res.status).toBe(200);
    const { data } = (await json(res)) as {
      data: { items: Array<{ aliasStatus: string; currentAliasStatus: string | null }> };
    };
    expect(data.items[0]?.aliasStatus).toBe("unregistered");
    expect(data.items[0]?.currentAliasStatus).toBeNull();
  });
  it("returns a stable cursor for the next receive log page", async () => {
    const rows = [logRow(), logRow({ id: "log_2", received_at: "2026-08-28T00:00:00.000Z" })];
    const { db, queries } = stubD1(({ sql }) => {
      if (sql.startsWith("SELECT status, local_part, domain")) return [];
      return rows;
    });

    const first = await app.request("/api/logs?limit=1", {}, makeEnv(db));
    expect(first.status).toBe(200);
    const firstData = (await json(first)).data as {
      items: Array<{ id: string }>;
      nextCursor: string | null;
    };
    expect(firstData.items).toHaveLength(1);
    expect(firstData.nextCursor).toBeTruthy();

    const next = await app.request(
      `/api/logs?limit=1&cursor=${encodeURIComponent(firstData.nextCursor ?? "")}`,
      {},
      makeEnv(db),
    );
    expect(next.status).toBe(200);
    const receiveQueries = queries.filter(({ sql }) => sql.includes("FROM receive_logs"));
    expect(receiveQueries[0]?.bindings).toEqual([2]);
    expect(receiveQueries[1]?.sql).toContain("(received_at, id) < (?, ?)");
    expect(receiveQueries[1]?.bindings).toEqual(["2026-08-29T00:00:00.000Z", "log_1", 2]);
  });
  it("treats a date-only upper bound as the whole UTC day", async () => {
    const { db, queries } = stubD1(({ sql }) => {
      if (sql.startsWith("SELECT status, local_part, domain")) return [];
      return [];
    });
    const res = await app.request("/api/logs?from=2026-01-02&to=2026-01-02", {}, makeEnv(db));
    expect(res.status).toBe(200);
    const receiveQuery = queries.find(({ sql }) => sql.includes("FROM receive_logs"));
    expect(receiveQuery?.sql).toContain("received_at >= ?");
    expect(receiveQuery?.sql).toContain("received_at < ?");
    expect(receiveQuery?.bindings).toEqual([
      "2026-01-02T00:00:00.000Z",
      "2026-01-03T00:00:00.000Z",
      51,
    ]);
  });
  it("keeps current alias lookup within D1 binding limits", async () => {
    const rows = Array.from({ length: 101 }, (_, index) =>
      logRow({
        id: `log_${index}`,
        rcpt_to: `recipient-${index}@maskly.example`,
      }),
    );
    const cursor = btoa(
      JSON.stringify({ receivedAt: "2026-08-30T00:00:00.000Z", id: "log_cursor" }),
    )
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
    const { db, queries } = stubD1(({ sql, bindings }) => {
      if (sql.startsWith("SELECT status, local_part, domain")) {
        if (bindings.length > 100) return new Error("too many SQL variables");
        return [];
      }
      return rows;
    });
    const response = await app.request(
      `/api/logs?limit=100&cursor=${encodeURIComponent(cursor)}`,
      {},
      makeEnv(db),
    );
    expect(response.status).toBe(200);
    const data = (await json(response)).data as { items: unknown[] };
    expect(data.items).toHaveLength(100);
    expect(
      queries
        .filter(({ sql }) => sql.startsWith("SELECT status, local_part, domain"))
        .map(({ bindings }) => bindings.length),
    ).toEqual([80, 80, 40]);
  });

  it.each([
    ["an invalid timestamp", { receivedAt: "not-a-date", id: "log_1" }],
    ["an invalid id", { receivedAt: "2026-08-29T00:00:00.000Z", id: "log id" }],
  ])("rejects a cursor with %s", async (_label, payload) => {
    const cursor = btoa(JSON.stringify(payload))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
    const { db } = stubD1(() => []);
    const res = await app.request(
      `/api/logs?cursor=${encodeURIComponent(cursor)}`,
      {},
      makeEnv(db),
    );
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ error: { code: "INVALID_CURSOR" } });
  });
});

describe("POST /api/aliases", () => {
  const body = {
    generationMode: "manual",
    localPart: "manual-alias",
    destinationIds: ["dst_1"],
    label: "Test",
  };
  const resolve = (query: Query): unknown => {
    if (query.sql.includes("FROM destinations WHERE status = 'verified'")) return [{ id: "dst_1" }];
    if (query.sql.includes("is_default = 1")) return { domain: "maskly.example" };
    if (query.sql.startsWith("SELECT a.*, COALESCE"))
      return aliasRow({ local_part: "manual-alias" });
    return null;
  };

  it("creates a manual alias and echoes it", async () => {
    const { db, queries } = stubD1(resolve);

    const res = await app.request(
      "/api/aliases",
      {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      },
      makeEnv(db),
    );
    expect(res.status).toBe(201);
    const payload = await json(res);
    expect(payload.data).toMatchObject({ fullAddress: "manual-alias@maskly.example" });

    const insert = queries.find(({ sql }) => sql.startsWith("INSERT INTO aliases"));
    expect(insert?.bindings.slice(0, 3)).toEqual([
      expect.stringMatching(/^als_/),
      "manual-alias",
      "maskly.example",
    ]);
    const links = queries.filter(({ sql }) => sql.startsWith("INSERT INTO alias_destinations"));
    expect(links).toHaveLength(1);
    expect(links[0]?.bindings).toEqual([expect.stringMatching(/^als_/), "dst_1"]);
  });

  it("creates a manual alias containing plus", async () => {
    const { db, queries } = stubD1(resolve);
    const res = await app.request(
      "/api/aliases",
      {
        method: "POST",
        body: JSON.stringify({ ...body, localPart: "manual+orders" }),
        headers: { "Content-Type": "application/json" },
      },
      makeEnv(db),
    );
    expect(res.status).toBe(201);
    const insert = queries.find(({ sql }) => sql.startsWith("INSERT INTO aliases"));
    expect(insert?.bindings[1]).toBe("manual+orders");
  });

  it("maps a UNIQUE violation to 409", async () => {
    const { db } = stubD1((query) => {
      if (query.sql.startsWith("INSERT INTO aliases"))
        return new Error("UNIQUE constraint failed: aliases.local_part, aliases.domain");
      return resolve(query);
    });

    const res = await app.request(
      "/api/aliases",
      {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      },
      makeEnv(db),
    );
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ data: null, error: { code: "ALIAS_ALREADY_EXISTS" } });
  });

  it("lets a non-UNIQUE database failure surface as 500", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { db } = stubD1((query) => {
      if (query.sql.startsWith("INSERT INTO aliases")) return new Error("D1_ERROR: network lost");
      return resolve(query);
    });

    const res = await app.request(
      "/api/aliases",
      {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      },
      makeEnv(db),
    );
    expect(res.status).toBe(500);
    expect(await json(res)).toMatchObject({ data: null, error: { code: "INTERNAL_ERROR" } });
    expect(consoleError).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });

  it("gives up generating a unique random alias after 10 attempts", async () => {
    const { db, queries } = stubD1((query) => {
      if (query.sql.startsWith("INSERT INTO aliases"))
        return new Error("UNIQUE constraint failed: aliases.local_part, aliases.domain");
      if (query.sql.includes("FROM destinations WHERE status = 'verified'"))
        return [{ id: "dst_1" }];
      if (query.sql.includes("is_default = 1")) return { domain: "maskly.example" };
      return null;
    });

    const res = await app.request(
      "/api/aliases",
      {
        method: "POST",
        body: JSON.stringify({ generationMode: "random", destinationIds: ["dst_1"] }),
        headers: { "Content-Type": "application/json" },
      },
      makeEnv(db),
    );
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ error: { code: "ALIAS_ALREADY_EXISTS" } });
    const attempts = queries.filter(
      ({ sql, method }) => sql.startsWith("INSERT INTO aliases") && method === "run",
    );
    expect(attempts).toHaveLength(10);
  });

  it("rejects an invalid body with a 400 envelope", async () => {
    const { db } = stubD1(() => null);
    const res = await app.request(
      "/api/aliases",
      {
        method: "POST",
        body: JSON.stringify({ generationMode: "bogus", destinationIds: [] }),
        headers: { "Content-Type": "application/json" },
      },
      makeEnv(db),
    );
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({
      data: null,
      error: { code: "INVALID_GENERATION_MODE" },
    });
  });
});

describe("PATCH /api/aliases/:id", () => {
  it("updates only the provided column", async () => {
    const { db, queries } = stubD1(({ sql }) => {
      if (sql.startsWith("SELECT a.*, COALESCE")) return aliasRow({ label: "New" });
      return null;
    });

    const res = await app.request(
      "/api/aliases/als_1",
      {
        method: "PATCH",
        body: JSON.stringify({ label: "New" }),
        headers: { "Content-Type": "application/json" },
      },
      makeEnv(db),
    );
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ data: { label: "New" } });

    const update = queries.find(({ sql }) => sql.startsWith("UPDATE aliases SET"));
    expect(update?.sql).toContain("label = ?");
    expect(update?.sql).not.toContain("local_part");
  });
});

describe("DELETE /api/aliases/:id", () => {
  const request = (db: D1Database) =>
    app.request("/api/aliases/als_missing", { method: "DELETE" }, makeEnv(db));

  it("soft-deletes and returns 204", async () => {
    const { db } = stubD1(() => ({ meta: { changes: 1 } }));
    const res = await request(db);
    expect(res.status).toBe(204);
  });

  it("returns 404 when the alias does not exist", async () => {
    const { db } = stubD1(() => ({ meta: { changes: 0 } }));
    const res = await request(db);
    expect(res.status).toBe(404);
    expect(await json(res)).toMatchObject({ error: { code: "ALIAS_NOT_FOUND" } });
  });
});

describe("POST /api/logs/blocked-recipient", () => {
  const request = (db: D1Database, body: unknown) =>
    app.request(
      "/api/logs/blocked-recipient",
      {
        method: "POST",
        body: JSON.stringify(body),
        headers: { "Content-Type": "application/json" },
      },
      makeEnv(db),
    );

  it("creates a disabled alias for an unregistered recipient", async () => {
    const { db, queries } = stubD1((query) => {
      if (query.sql.startsWith("SELECT domain FROM domains")) return { domain: "maskly.example" };
      if (query.sql.startsWith("SELECT id, status FROM aliases")) return null;
      return null;
    });
    const res = await request(db, { rcptTo: "Spam-Bot@Maskly.Example" });
    expect(res.status).toBe(204);
    const insert = queries.find(({ sql }) => sql.startsWith("INSERT INTO aliases"));
    expect(insert?.sql).toContain("'disabled'");
    expect(insert?.bindings.slice(1, 3)).toEqual(["spam-bot", "maskly.example"]);
  });

  it("promotes a deleted address to disabled", async () => {
    const { db, queries } = stubD1((query) => {
      if (query.sql.startsWith("SELECT domain FROM domains")) return { domain: "maskly.example" };
      if (query.sql.startsWith("SELECT id, status FROM aliases"))
        return { id: "als_1", status: "deleted" };
      return null;
    });
    const res = await request(db, { rcptTo: "spam-bot@maskly.example" });
    expect(res.status).toBe(204);
    expect(queries.some(({ sql }) => sql.startsWith("INSERT INTO aliases"))).toBe(false);
    const update = queries.find(({ sql }) => sql.startsWith("UPDATE aliases SET"));
    expect(update?.sql).toContain("status = 'disabled'");
  });

  it("is idempotent for an already-disabled address", async () => {
    const { db, queries } = stubD1((query) => {
      if (query.sql.startsWith("SELECT domain FROM domains")) return { domain: "maskly.example" };
      if (query.sql.startsWith("SELECT id, status FROM aliases"))
        return { id: "als_1", status: "disabled" };
      return null;
    });
    const res = await request(db, { rcptTo: "spam-bot@maskly.example" });
    expect(res.status).toBe(204);
    expect(
      queries.some(
        ({ sql }) => sql.startsWith("UPDATE aliases SET") || sql.startsWith("INSERT INTO aliases"),
      ),
    ).toBe(false);
  });

  it("refuses a live alias with 409", async () => {
    const { db } = stubD1((query) => {
      if (query.sql.startsWith("SELECT domain FROM domains")) return { domain: "maskly.example" };
      if (query.sql.startsWith("SELECT id, status FROM aliases"))
        return { id: "als_1", status: "active" };
      return null;
    });
    const res = await request(db, { rcptTo: "spam-bot@maskly.example" });
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ error: { code: "ALIAS_ACTIVE" } });
  });

  it("refuses an unaccepted domain with 409", async () => {
    const { db } = stubD1(() => null);
    const res = await request(db, { rcptTo: "spam-bot@elsewhere.example" });
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ error: { code: "DOMAIN_NOT_ACCEPTED" } });
  });

  it("rejects a malformed address with 400", async () => {
    const { db } = stubD1(() => null);
    const res = await request(db, { rcptTo: "not-an-address" });
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ error: { code: "INVALID_INPUT" } });
  });
});
describe("unknown API paths", () => {
  it("returns the NOT_FOUND envelope", async () => {
    const { db } = stubD1(() => null);
    const res = await app.request("/api/nope", {}, makeEnv(db));
    expect(res.status).toBe(404);
    expect(await json(res)).toMatchObject({ error: { code: "NOT_FOUND" } });
  });
});
