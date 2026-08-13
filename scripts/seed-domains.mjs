// Bootstraps multi-domain data right after migration 0005.
//
// Migration 0005 is schema-only (it cannot read MASKLY_EMAIL_DOMAIN from the
// environment), so existing aliases are copied with a placeholder domain ("").
// This script, run once as part of `pnpm deploy:db`, seeds the current single
// domain into the `domains` table (as the default when none exists yet) and
// backfills every placeholder alias to that domain. It is idempotent: re-runs
// skip the insert and touch no aliases.
//
// It talks to the D1 REST API directly with the deploy token (D1 Edit), which
// the migrations step already requires, so no extra credentials or wrangler
// subprocess are needed.

import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DOMAIN_PATTERN =
  /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

const ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

export function normalizeDomain(value) {
  return (value ?? "").trim().toLowerCase();
}

export function validateDomain(value) {
  const domain = normalizeDomain(value);
  if (!domain) return "MASKLY_EMAIL_DOMAIN must be set.";
  if (domain.includes("@")) return "MASKLY_EMAIL_DOMAIN must not contain '@'.";
  if (!DOMAIN_PATTERN.test(domain))
    return `MASKLY_EMAIL_DOMAIN is not a valid hostname: ${domain}`;
  return null;
}

export function newDomainId() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `dom_${Array.from(bytes, (byte) => ID_ALPHABET[byte % ID_ALPHABET.length]).join("")}`;
}

export function seedStatements(domain, id = newDomainId()) {
  return [
    {
      // Insert the legacy single domain. It becomes the default only when no
      // default exists yet, so re-runs (or later manual additions) never create
      // a second default.
      sql: "INSERT INTO domains (id, domain, is_default, created_at, updated_at) SELECT ?1, ?2, CASE WHEN EXISTS (SELECT 1 FROM domains WHERE is_default = 1) THEN 0 ELSE 1 END, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP WHERE NOT EXISTS (SELECT 1 FROM domains WHERE domain = ?2 COLLATE NOCASE)",
      params: [id, domain],
    },
    {
      // Backfill aliases still carrying the migration placeholder domain.
      sql: "UPDATE aliases SET domain = ?1 WHERE domain = ''",
      params: [domain],
    },
  ];
}

export function d1QueryUrl(accountId, databaseId) {
  return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
    accountId,
  )}/d1/database/${encodeURIComponent(databaseId)}/query`;
}

export async function seedDomains({
  domain,
  accountId,
  databaseId,
  apiToken,
  fetcher = fetch,
  id = newDomainId(),
}) {
  const error = validateDomain(domain);
  if (error) throw new Error(error);
  const normalized = normalizeDomain(domain);
  const statements = seedStatements(normalized, id);
  for (const statement of statements) {
    const response = await fetcher(d1QueryUrl(accountId, databaseId), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ sql: statement.sql, params: statement.params }),
    });
    const payload = await response.json();
    if (!response.ok || !payload.success) {
      const message = payload?.errors?.[0]?.message ?? response.statusText;
      throw new Error(`D1 domain seed failed: ${message}`);
    }
  }
  return { id, domain: normalized };
}

async function main() {
  const domain = process.env.MASKLY_EMAIL_DOMAIN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const databaseId = process.env.CLOUDFLARE_D1_DATABASE_ID;
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;
  for (const [name, value] of [
    ["MASKLY_EMAIL_DOMAIN", domain],
    ["CLOUDFLARE_ACCOUNT_ID", accountId],
    ["CLOUDFLARE_D1_DATABASE_ID", databaseId],
    ["CLOUDFLARE_API_TOKEN", apiToken],
  ]) {
    if (!value) throw new Error(`${name} must be set before seeding domains.`);
  }
  const result = await seedDomains({ domain, accountId, databaseId, apiToken });
  console.log(`Seeded domain ${result.domain} (id=${result.id}).`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
