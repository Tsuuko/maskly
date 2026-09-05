import { normalizeDomain, randomId, validateDomain } from "@maskly/shared";
import { Hono } from "hono";
import { ApiError, asRecord, ok } from "../http.js";
import type { AppBindings } from "../types.js";
import { fetchRoutingDomains } from "./cloudflare.js";

export const domainRoutes = new Hono<AppBindings>();

// --- Domains -----------------------------------------------------------------
// Manual domain registration. Adding a domain here only makes the app accept
// mail for it once Cloudflare Email Routing's catch-all for that domain points
// at the email worker (the manual Cloudflare step is unavoidable).

domainRoutes.post("/domains", async (c) => {
  const body = asRecord(await c.req.json<unknown>());
  if (typeof body.domain !== "string" || !body.domain.trim())
    throw new ApiError(400, "INVALID_INPUT", "domain must be a non-empty string.");
  const raw = body.domain;
  const error = validateDomain(raw);
  if (error) throw new ApiError(400, "INVALID_DOMAIN", error);
  const domain = normalizeDomain(raw);
  const id = randomId("dom");
  const now = new Date().toISOString();
  // First domain becomes the default; later additions stay non-default.
  const row = await c.env.DB.prepare(
    "INSERT INTO domains (id, domain, is_default, created_at, updated_at) SELECT ?, ?, CASE WHEN EXISTS (SELECT 1 FROM domains) THEN 0 ELSE 1 END, ?, ? WHERE NOT EXISTS (SELECT 1 FROM domains WHERE domain = ? COLLATE NOCASE) RETURNING id",
  )
    .bind(id, domain, now, now, domain)
    .first<{ id: string }>();
  if (!row) throw new ApiError(409, "DOMAIN_ALREADY_EXISTS", "Domain already registered.");
  return ok(c, { id: row.id, domain }, 201);
});

domainRoutes.delete("/domains/:id", async (c) => {
  const id = c.req.param("id");
  const row = await c.env.DB.prepare("SELECT id, is_default FROM domains WHERE id = ?")
    .bind(id)
    .first<{ id: string; is_default: number }>();
  if (!row) throw new ApiError(404, "DOMAIN_NOT_FOUND", "Domain not found.");
  const total = await c.env.DB.prepare("SELECT COUNT(*) AS count FROM domains").first<{
    count: number;
  }>();
  if ((total?.count ?? 0) <= 1)
    throw new ApiError(400, "LAST_DOMAIN", "At least one domain must remain.");
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM domains WHERE id = ?").bind(id),
    // Promote another domain to default so alias creation always has one.
    ...(row.is_default === 1
      ? [
          c.env.DB.prepare(
            "UPDATE domains SET is_default = 1, updated_at = ? WHERE id = (SELECT id FROM domains ORDER BY created_at, id LIMIT 1)",
          ).bind(new Date().toISOString()),
        ]
      : []),
  ]);
  return ok(c, { deleted: true });
});

domainRoutes.patch("/domains/:id", async (c) => {
  const body = asRecord(await c.req.json<unknown>());
  if (body.isDefault !== true)
    throw new ApiError(400, "INVALID_INPUT", "Only { isDefault: true } is supported.");
  const id = c.req.param("id");
  const exists = await c.env.DB.prepare("SELECT 1 FROM domains WHERE id = ?").bind(id).first();
  if (!exists) throw new ApiError(404, "DOMAIN_NOT_FOUND", "Domain not found.");
  const now = new Date().toISOString();
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE domains SET is_default = 0").bind(),
    c.env.DB.prepare("UPDATE domains SET is_default = 1, updated_at = ? WHERE id = ?").bind(
      now,
      id,
    ),
  ]);
  return ok(c, { updated: true });
});

domainRoutes.post("/domains/sync", async (c) => {
  const verifiedDomains = await fetchRoutingDomains(
    c.env.CLOUDFLARE_ACCOUNT_ID,
    c.env.EMAIL_WORKER_NAME,
    c.env.EMAIL_ROUTING_API_TOKEN,
  );
  const verifiedSet = new Set(verifiedDomains);
  const existing = await c.env.DB.prepare("SELECT id, domain FROM domains").all<{
    id: string;
    domain: string;
  }>();
  const existingSet = new Set(existing.results.map((row) => row.domain.toLowerCase()));
  const syncedAt = new Date().toISOString();
  // Refresh each domain's verified flag from Cloudflare; insert any new ones.
  // Additive only: sync never removes a domain or changes the default, so a
  // disabled catch-all or manual removal never orphans existing aliases.
  const statements: D1PreparedStatement[] = existing.results.map((row) =>
    c.env.DB.prepare("UPDATE domains SET verified = ?, updated_at = ? WHERE id = ?").bind(
      verifiedSet.has(row.domain.toLowerCase()) ? 1 : 0,
      syncedAt,
      row.id,
    ),
  );
  const added = verifiedDomains.filter((domain) => !existingSet.has(domain));
  for (const domain of added) {
    statements.push(
      c.env.DB.prepare(
        "INSERT INTO domains (id, domain, is_default, verified, created_at, updated_at) VALUES (?, ?, 0, 1, ?, ?)",
      ).bind(randomId("dom"), domain, syncedAt, syncedAt),
    );
  }
  statements.push(
    c.env.DB.prepare(
      "UPDATE domains SET is_default = 1, updated_at = ? WHERE id = (SELECT id FROM domains ORDER BY created_at, id LIMIT 1) AND NOT EXISTS (SELECT 1 FROM domains WHERE is_default = 1)",
    ).bind(syncedAt),
  );
  await c.env.DB.batch(statements);
  return ok(c, {
    syncedAt,
    count: verifiedDomains.length,
    added: added.length,
  });
});
