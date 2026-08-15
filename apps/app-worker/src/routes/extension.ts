import { siteKeyFromUrlSync, siteLabelFromKey } from "@maskly/shared";
import { Hono } from "hono";
import { ApiError, asRecord, ok } from "../http.js";
import { type AliasRow, mapAlias } from "../mappers.js";
import type { AppBindings } from "../types.js";
import { aliasRoutes } from "./aliases.js";

export const extensionRoutes = new Hono<AppBindings>();
const ALIAS_SELECT = `SELECT a.*, COALESCE((SELECT json_group_array(json_object('id', d.id, 'email', d.email, 'status', d.status)) FROM alias_destinations ad JOIN destinations d ON d.id = ad.destination_id WHERE ad.alias_id = a.id), '[]') AS destinations_json FROM aliases a`;

extensionRoutes.get("/extension/site", async (c) => {
  const url = c.req.query("url");
  if (!url) throw new ApiError(400, "URL_REQUIRED", "Current page URL is required.");
  const siteKey = siteKeyFromUrlSync(url);
  if (!siteKey) throw new ApiError(400, "INVALID_URL", "Current page URL is invalid.");
  const [rows, settings, counter, domains] = await Promise.all([
    c.env.DB.prepare(
      `${ALIAS_SELECT} WHERE a.site_key = ? AND a.status = 'active' ORDER BY a.created_at DESC`,
    )
      .bind(siteKey)
      .all<AliasRow>(),
    c.env.DB.prepare(
      "SELECT default_generation_mode, default_site_random_length, default_random_length, default_incremental_prefix FROM settings WHERE id = 1",
    ).first<{
      default_generation_mode: string;
      default_site_random_length: number;
      default_random_length: number;
      default_incremental_prefix: number;
    }>(),
    c.env.DB.prepare("SELECT next_number FROM alias_generation_counters WHERE site_key = ?")
      .bind(siteKey)
      .first<{ next_number: number }>(),
    c.env.DB.prepare("SELECT domain FROM domains ORDER BY is_default DESC, domain").all<{
      domain: string;
    }>(),
  ]);
  if (!settings) throw new ApiError(500, "SETTINGS_MISSING", "Settings row is missing.");
  const { default_incremental_prefix, ...defaults } = settings;
  return ok(c, {
    siteKey,
    siteLabel: siteLabelFromKey(siteKey),
    aliases: rows.results.map((row) => mapAlias(row)),
    defaults,
    defaultIncrementalPrefix: default_incremental_prefix === 1,
    nextNumber: counter?.next_number ?? 1,
    domains: domains.results.map((row) => row.domain),
  });
});

extensionRoutes.post("/extension/aliases", async (c) => {
  const body = asRecord(await c.req.json<unknown>());
  if (typeof body.siteUrl !== "string")
    throw new ApiError(400, "URL_REQUIRED", "Site URL is required.");
  const settings = await c.env.DB.prepare(
    `SELECT s.default_destination_id, s.default_site_random_length, s.default_random_length, d.status FROM settings s LEFT JOIN destinations d ON d.id = s.default_destination_id WHERE s.id = 1`,
  ).first<{
    default_destination_id: string | null;
    default_site_random_length: number;
    default_random_length: number;
    status: string | null;
  }>();
  if (!settings?.default_destination_id || settings.status !== "verified")
    throw new ApiError(
      400,
      "DEFAULT_DESTINATION_UNAVAILABLE",
      "A verified default destination is required.",
    );
  const mode = body.generationMode === "random" ? "random" : "site_random";
  const siteKey = siteKeyFromUrlSync(body.siteUrl);
  const forwardedBody = {
    generationMode: mode,
    siteName: siteLabelFromKey(siteKey),
    randomLength:
      typeof body.randomLength === "number"
        ? body.randomLength
        : mode === "random"
          ? settings.default_random_length
          : settings.default_site_random_length,
    destinationIds: [settings.default_destination_id],
    siteUrl: body.siteUrl,
    siteKey,
    label: siteLabelFromKey(siteKey),
    incrementalPrefix: body.incrementalPrefix,
    ...(typeof body.domain === "string" && body.domain ? { domain: body.domain } : {}),
  };
  return aliasRoutes.request(
    "/aliases",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(forwardedBody),
    },
    c.env,
  );
});

extensionRoutes.patch("/extension/aliases/:id", async (c) => {
  const body = await c.req.text();
  return aliasRoutes.request(
    `/aliases/${encodeURIComponent(c.req.param("id"))}`,
    {
      method: "PATCH",
      headers: { "Content-Type": c.req.header("Content-Type") ?? "application/json" },
      body,
    },
    c.env,
  );
});

extensionRoutes.delete("/extension/aliases/:id", (c) =>
  aliasRoutes.request(
    `/aliases/${encodeURIComponent(c.req.param("id"))}`,
    { method: "DELETE" },
    c.env,
  ),
);
