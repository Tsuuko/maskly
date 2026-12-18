# maskly

[English](README.md) | [日本語](README.ja.md)

Personal, self-hosted inbound-only email alias manager built on Cloudflare Workers, D1, R2, and Email Routing.

[Features](#features) · [Prerequisites](#prerequisites--scope) · [Self-Hosting](#self-hosting) · [Architecture](#architecture) · [Development](#development)

![maskly Aliases UI](docs/images/aliases.png)

## Features

- **Multi-domain & multi-destination aliases** — Sync catch-all domains from Cloudflare Email Routing and manage aliases per `(local_part, domain)`, with multiple verified forwarding targets, optional catch-all routing (rejected when unconfigured), soft-delete restore/purge, bulk actions, and CSV/JSON export. Disabled aliases reject mail; deleted aliases fall back to catch-all like unregistered addresses.
- **Flexible alias generation & numbering** — Supports `Site + random` (with optional per-site incrementing numbers at the start of the random part, e.g. `example-1a2b@...`, managed in the **Numbering** view), `Random`, and `Manual` modes.
- **Chrome extension & URL quick-create** — List active aliases for the current site, create and copy aliases, pick domains, toggle per-site numbering (`Next #N`), and edit or soft-delete aliases from the popup, or trigger one-step creation via `/aliases?siteUrl=...`.
- **Scoped blocking rules** — Reject blocked sender addresses or domains (including subdomains) across both the SMTP envelope sender and parsed `From` header before reading the body or forwarding. Filter subjects globally, on **Unregistered (catch-all)** mail, or per alias.
- **Receive logs & Failed Inbox** — Search and inspect delivery history with per-destination results, run inline **Create alias** / **Block recipient** actions on unregistered logs, and prune logs older than 60 days via daily Cron. On partial or full delivery failure, raw MIME (up to 25 MiB) is streamed to R2 and viewed in a sanitized sandboxed iframe (external images off by default; `no-referrer` when loaded) with attachment and `.eml` download.
- **Zero Trust ready** — Disables `workers.dev` and preview URLs on both Workers by default. Protecting the custom hostname with Cloudflare Access is required during deployment.

### Create a site alias from a URL

Open `/aliases?siteUrl=<URL-encoded HTTP(S) URL>` on your maskly host to create a new alias automatically without a confirmation step:

```text
/aliases?siteUrl=https%3A%2F%2Fexample.com
```

This uses **Site + random**, derives the site name and label from the URL, and applies your default verified domain, verified destination, site-random length, and numbering setting. The completion dialog lets you copy or delete the alias. Missing defaults or a failed request leave an editable form; creation is not retried automatically.

The `siteUrl` parameter is stripped before creation to prevent replay on reload or back navigation. Opening the original link again creates another alias, even for the same site. The target site is never fetched, though the URL itself is sent to the maskly API and stored in D1 (avoid URLs with secrets in query parameters).

## Prerequisites & Scope

- **Inbound-only & single-user**: maskly forwards inbound mail only (no outbound sending/replies) and assumes a personal, single-tenant deployment with no per-user data isolation.
- **Cloudflare account & custom domain(s)**: Requires Email Routing, D1, R2 (R2 subscription activation required), and Zero Trust Access.
- **Plan limits**: Works on Workers Free for light personal traffic, but heavy messages or complex rules can hit CPU limits; free-tier operation is not guaranteed.

## Self-Hosting

The full setup flow is: **create D1 & R2 → deploy Workers & migrations → create Cloudflare Access before attaching the Custom Domain → configure domains & destinations in Settings → switch Email Routing catch-all to `maskly-email` → verify domain sync and delivery**.

Follow the step-by-step **[Production Deployment & GitHub Actions Guide](docs/deployment.md)**.

## Security & Privacy

- **Cloudflare Access is mandatory**: `maskly-app` does not implement its own authentication. Create the Access application and Allow policy before publishing its Custom Domain, and never expose unprotected routes.
- **Extension authentication vs. CORS**: Protect `/api/extension/*` with a dedicated Cloudflare Access **Service Auth** application and service token (`credentials: "omit"`). `CHROME_EXTENSION_ORIGIN` controls CORS headers only and is not an authentication mechanism. The extension requests host permissions dynamically for your API origin and uses the `tabs` permission to read the active tab URL.
- **Data retention**: Fully succeeded deliveries never store message bodies—only metadata logs (auto-deleted after 60 days). Partial or full delivery failures store raw MIME in R2; Failed Inbox bodies, attachment caches, and recovery sidecars are **not** auto-deleted, so keep the R2 bucket private.
- **URL handling**: Both the extension and `/aliases?siteUrl=...` submit the page URL to the maskly API and store it in D1. Avoid triggering alias creation on URLs containing sensitive tokens in query strings.

## Architecture

```mermaid
flowchart LR
  Sender["Inbound Email"] --> ER["Cloudflare Email Routing"]
  ER --> EmailWorker["maskly-email (Email Worker)"]
  EmailWorker -->|"Verified forward"| Dest["Destination Mailboxes"]
  EmailWorker --> D1[("Cloudflare D1")]
  EmailWorker -->|"On partial/full failure"| R2[("Cloudflare R2")]

  Browser["Web UI / Chrome Extension"] --> Access["Cloudflare Access"]
  Access --> AppWorker["maskly-app (App Worker)"]
  AppWorker --> D1
  AppWorker --> R2
  AppWorker -->|"Domain & destination sync"| CFAPI["Cloudflare API"]
```

| Path | Description |
| --- | --- |
| `apps/web` | React + Vite management UI (MSW mocks enabled by default in dev) |
| `apps/app-worker` | Hono API and static asset server (`maskly-app`) |
| `apps/email-worker` | Inbound Email Routing handler (`maskly-email`) |
| `apps/extension` | WXT Chrome extension (MV3) |
| `packages/shared` | Shared types, validation, and utilities |
| `migrations/` | Cloudflare D1 SQL migrations |

## Development

Requirements: **Node.js 24+** (Node.js 24 recommended; Node.js 25+ no longer bundles Corepack) and **pnpm 12.0.0**.

### Try the UI locally (no Cloudflare account required)

In development, the Web app uses MSW API mocks by default, so you can explore the full UI immediately:

```sh
pnpm install
pnpm --filter @maskly/web dev
```

<details>
<summary>Develop against the local App Worker, run checks, and enable pre-commit secret scanning</summary>

If Corepack is not enabled (or on Node.js 25+, install `pnpm@12.0.0` directly):

```sh
corepack enable
pnpm install
pnpm check
```

Build the Web assets once (required by `wrangler dev` because `apps/app-worker/wrangler.jsonc` references `../web/dist`), apply local D1 migrations, then start both processes in separate terminals:

```sh
pnpm --filter @maskly/web build
pnpm --filter @maskly/app-worker db:migrate:local
pnpm --filter @maskly/app-worker dev
pnpm --filter @maskly/web dev
```

Set `VITE_API_MOCKING=false` in `apps/web/.env.local` to talk to `http://localhost:8787` instead of MSW. To test Cloudflare destination/domain sync locally, also provide `EMAIL_ROUTING_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in `apps/app-worker/.dev.vars`. Production builds disable mocks automatically via `apps/web/.env.production`.

#### Pre-commit secret scanning (optional)

Lefthook is configured via `pnpm install` (`prepare`) and runs `gitleaks` on staged changes during `git commit`. If you use [mise](https://mise.jdx.dev/), install `gitleaks` from [mise.toml](mise.toml):

```sh
mise install
```

If `gitleaks` is not installed locally, the hook prints a warning and allows the commit to proceed.

</details>

## Documentation

- [Production Deployment & GitHub Actions](docs/deployment.md) — Cloudflare setup, D1/R2 provisioning, Access policies, extension setup, updates, and release workflows.
- [Email Worker Failure Handling & Benchmark](apps/email-worker/README.md) — R2 preservation guarantees, recovery sidecars, and local CPU benchmark.

## License

[MIT](LICENSE)
