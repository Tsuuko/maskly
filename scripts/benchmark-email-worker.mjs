// Local JS CPU comparison only: D1, R2 and forwarding are stubbed. This does not
// measure Cloudflare CPU billing or prove that an invocation fits the free tier.
// Run with Node 24+: node scripts/benchmark-email-worker.mjs
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// The source uses emitted .js paths; Node's native TypeScript loader needs .ts.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error.code !== "ERR_MODULE_NOT_FOUND" || !/^\.\.?\/.*\.js$/.test(specifier)) throw error;
      return nextResolve(specifier.replace(/\.js$/, ".ts"), context);
    }
  },
});
const { default: worker } = await import("../apps/email-worker/src/index.ts");
const samples = 7;
const cases = [
  { name: "plain / no rules", encoded: false, ruleCount: 0 },
  { name: "encoded / no rules", encoded: true, ruleCount: 0 },
  { name: "encoded / 500 rules per scope", encoded: true, ruleCount: 500 },
];

for (const scenario of cases) {
  const iterations = scenario.ruleCount ? 10_000 : 100_000;
  const patterns = Array.from(
    { length: scenario.ruleCount },
    (_, index) => `blocked subject ${index}`,
  );
  const context = {
    domain_accepted: 1,
    id: "als_test",
    local_part: "shop",
    status: "active",
    catch_all_configured: 0,
    blocked_sender_addresses: JSON.stringify(patterns.map((_, i) => `blocked${i}@example.org`)),
    blocked_sender_domains: JSON.stringify(patterns.map((_, i) => `blocked${i}.example.org`)),
    all_blocked_subject_patterns: JSON.stringify(patterns),
    blocked_subject_patterns: "[]",
    alias_blocked_subject_patterns: JSON.stringify(patterns),
    destinations_json: JSON.stringify([{ id: "dst_test", email: "owner@example.org" }]),
  };
  let forwarded = 0;
  let batches = 0;
  const env = {
    DB: {
      prepare() {
        return {
          bind() {
            return this;
          },
          async first() {
            return context;
          },
          async all() {
            return { results: [{ id: "dst_test", email: "owner@example.org" }] };
          },
        };
      },
      async batch() {
        batches++;
        return [];
      },
    },
    FAILED_MAILS: {
      put() {
        assert.fail("A successfully forwarded message must not be stored in R2");
      },
    },
  };
  const message = {
    to: "shop@example.com",
    from: "sender@example.org",
    headers: new Headers({
      from: scenario.encoded
        ? "=?UTF-8?B?44OG44K544OI?= <sender@example.org>"
        : "Sender <sender@example.org>",
      subject: scenario.encoded
        ? "=?UTF-8?B?44GU5rOo5paH44Gu56K66KqN?="
        : "Your order confirmation",
      "message-id": "<benchmark@example.org>",
    }),
    rawSize: 1024,
    get raw() {
      throw new Error("A successfully forwarded message must not read raw MIME");
    },
    async forward() {
      forwarded++;
    },
    setReject() {
      assert.fail("Benchmark fixtures must not be rejected");
    },
  };
  for (let i = 0; i < iterations; i++) await worker.email(message, env);
  const timings = [];
  for (let sample = 0; sample < samples; sample++) {
    const start = process.cpuUsage();
    for (let i = 0; i < iterations; i++) await worker.email(message, env);
    const elapsed = process.cpuUsage(start);
    timings.push((elapsed.user + elapsed.system) / iterations);
  }
  assert.equal(forwarded, iterations * (samples + 1));
  assert.equal(batches, forwarded);
  timings.sort((a, b) => a - b);
  console.log(
    `${scenario.name}: ${timings[Math.floor(samples / 2)].toFixed(2)} us/message (median)`,
  );
}
