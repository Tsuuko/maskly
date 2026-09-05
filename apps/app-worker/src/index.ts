import { Hono } from "hono";
import { cors } from "hono/cors";
import { ApiError, fail } from "./http.js";
import { aliasRoutes } from "./routes/aliases.js";
import { extensionRoutes } from "./routes/extension.js";
import { failedInboxRoutes } from "./routes/failed-inbox.js";
import { logRoutes } from "./routes/logs.js";
import { blockingRoutes } from "./routes/blocking.js";
import { domainRoutes } from "./routes/domains.js";
import { settingsRoutes } from "./routes/settings.js";
import type { AppBindings, Env } from "./types.js";

const app = new Hono<AppBindings>();

app.use("/api/extension/*", async (c, next) => {
  const middleware = cors({
    origin: (origin) => (origin === c.env.CHROME_EXTENSION_ORIGIN ? origin : ""),
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "CF-Access-Client-Id", "CF-Access-Client-Secret"],
  });
  return middleware(c, next);
});
app.route("/api", settingsRoutes);
app.route("/api", blockingRoutes);
app.route("/api", domainRoutes);
app.route("/api", aliasRoutes);
app.route("/api", logRoutes);
app.route("/api", failedInboxRoutes);
app.route("/api", extensionRoutes);
app.notFound((c) =>
  c.req.path.startsWith("/api/")
    ? c.json({ data: null, error: { code: "NOT_FOUND", message: "API endpoint not found." } }, 404)
    : c.env.ASSETS.fetch(c.req.raw),
);
app.onError((error, c) => {
  if (error instanceof ApiError) return fail(c, error);
  console.error("Unhandled app worker error", error);
  return fail(c, new ApiError(500, "INTERNAL_ERROR", "An unexpected error occurred."));
});

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      env.DB.prepare("DELETE FROM receive_logs WHERE received_at < ?")
        .bind(new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString())
        .run(),
    );
  },
};

export { app };
