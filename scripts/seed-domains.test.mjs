import assert from "node:assert/strict";
import test from "node:test";
import {
  d1QueryUrl,
  newDomainId,
  normalizeDomain,
  seedDomains,
  seedStatements,
  validateDomain,
} from "./seed-domains.mjs";

test("validateDomain rejects empty, '@', and invalid hostnames", () => {
  assert.equal(validateDomain(""), "MASKLY_EMAIL_DOMAIN must be set.");
  assert.match(validateDomain("a@b.com"), /must not contain '@'/);
  assert.match(validateDomain("not a domain"), /not a valid hostname/);
  assert.equal(validateDomain("tsuuko.dev"), null);
  assert.equal(validateDomain("  Alias.Example.COM  "), null);
});

test("normalizeDomain lowercases and trims", () => {
  assert.equal(normalizeDomain("  Alias.Example.COM  "), "alias.example.com");
});

test("newDomainId is prefixed and unique-ish", () => {
  const id = newDomainId();
  assert.match(id, /^dom_[a-z0-9]{12}$/);
  assert.notEqual(id, newDomainId());
});

test("seedStatements seeds the domain as default and backfills placeholder aliases", () => {
  const [insert, backfill] = seedStatements("tsuuko.dev", "dom_abc");
  assert.equal(insert.params[0], "dom_abc");
  assert.equal(insert.params[1], "tsuuko.dev");
  assert.match(insert.sql, /INSERT INTO domains/);
  // Default only when no default exists yet.
  assert.match(insert.sql, /CASE WHEN EXISTS \(SELECT 1 FROM domains WHERE is_default = 1\) THEN 0 ELSE 1 END/);
  // Idempotent: skipped when the domain already exists.
  assert.match(insert.sql, /WHERE NOT EXISTS \(SELECT 1 FROM domains WHERE domain = \?2 COLLATE NOCASE\)/);
  assert.equal(backfill.params[0], "tsuuko.dev");
  assert.match(backfill.sql, /UPDATE aliases SET domain = \?1 WHERE domain = ''/);
});

test("d1QueryUrl encodes account and database ids", () => {
  assert.equal(
    d1QueryUrl("acct 1", "db/x"),
    "https://api.cloudflare.com/client/v4/accounts/acct%201/d1/database/db%2Fx/query",
  );
});

test("seedDomains runs each statement against /query and returns the seeded domain", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, statusText: "OK", json: async () => ({ success: true, result: [] }) };
  };
  const result = await seedDomains({
    domain: "TSUUKO.dev",
    accountId: "acct",
    databaseId: "dbid",
    apiToken: "tok",
    fetcher,
    id: "dom_fixed",
  });
  assert.equal(result.domain, "tsuuko.dev");
  assert.equal(result.id, "dom_fixed");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.headers.Authorization, "Bearer tok");
  assert.match(calls[0].init.body, /INSERT INTO domains/);
  assert.match(calls[1].init.body, /UPDATE aliases/);
  const first = JSON.parse(calls[0].init.body);
  assert.deepEqual(first.params, ["dom_fixed", "tsuuko.dev"]);
});

test("seedDomains rejects an invalid domain before calling the API", async () => {
  let called = false;
  await assert.rejects(
    seedDomains({
      domain: "not valid",
      accountId: "a",
      databaseId: "d",
      apiToken: "t",
      fetcher: async () => {
        called = true;
        return { ok: true, json: async () => ({ success: true }) };
      },
    }),
  );
  assert.equal(called, false);
});

test("seedDomains surfaces D1 API failures", async () => {
  await assert.rejects(
    seedDomains({
      domain: "tsuuko.dev",
      accountId: "a",
      databaseId: "d",
      apiToken: "t",
      fetcher: async () => ({
        ok: false,
        status: 500,
        statusText: "Internal Server Error",
        json: async () => ({ success: false, errors: [{ message: "boom" }] }),
      }),
    }),
    /boom/,
  );
});
