# Production Deployment Guide

[English](deployment.md) | [日本語](deployment.ja.md) | [← Back to README](../README.md)

## Overview

maskly uses two Cloudflare Workers:

- `maskly-app` serves the web app and API. Publish it on a custom hostname protected by Cloudflare Access (`maskly-app` does not implement its own authentication).
- `maskly-email` receives inbound Email Routing catch-all messages. Both Workers disable `workers.dev` and preview URLs in `wrangler.jsonc`.

## Prerequisites

- **Local toolchain**: Node.js 24+ (Node.js 24 recommended; Node.js 25+ does not bundle Corepack) and **pnpm 12.0.0**.
- **Cloudflare account**:
  - Active DNS zone(s) for your email domain(s) with **Email Routing** enabled.
  - **R2** enabled on the account (Cloudflare requires a payment method on file to activate R2).
  - **Zero Trust Access** enabled for protecting `maskly-app`.
  - Workers Free can handle light personal traffic, but large messages or complex rules may hit CPU limits; free-tier operation is not guaranteed.
- **Destination addresses**: In **Email > Email Routing > Destination addresses**, add every forwarding address and complete its verification email.
- **Keep existing catch-all rules unchanged for now**: Do **not** point your domain's catch-all rule to `maskly-email` until Step 8, after you have configured domains and forwarding defaults in Settings.
- **Single-user scope**: All identities allowed by your Access policy share the same settings, aliases, logs, and failed inbox.

---

## 1. Install dependencies and configure Cloudflare authentication

Install repository dependencies first so Wrangler and the workspace scripts are available:

```sh
corepack enable   # On Node.js 25+, install pnpm@12.0.0 directly instead
pnpm install --frozen-lockfile
```

### Deployment authentication

For local deployment, authenticate Wrangler with `wrangler login`. Wrangler then uses the stored OAuth credentials, so `CLOUDFLARE_API_TOKEN` does not need to be set in `.env`:

```sh
pnpm --filter @maskly/app-worker exec wrangler login
```

GitHub Actions and other non-interactive environments cannot use `wrangler login`. Open **Cloudflare Dashboard > My Profile > API Tokens > Create Token > Create Custom Token** and create a deployment token scoped to **Account Resources: Include > Specific account > the account that owns maskly**:

| Scope | Permission | Access | Purpose |
| --- | --- | --- | --- |
| Account | Workers Scripts | Edit | Deploy both Workers and manage the App Worker secret |
| Account | D1 | Edit | Apply database migrations |
| Account | Workers R2 Storage | Edit | Configure the failed-message bucket binding |

Set this token as `CLOUDFLARE_API_TOKEN` in the non-interactive deployment environment. It is used only while deploying and is not stored in either Worker.

### Runtime token (for domain & destination sync)

The App Worker needs a separate read-only runtime token to list verified destination addresses and discover accepted domains. From the same API Tokens page, create another custom token scoped to:

- **Account Resources**: **Include > Specific account > the account that owns maskly**
- **Zone Resources**: **Include > All zones from an account** (or specific email domain zones)

Assign these exact permissions:

| Scope | Permission | Access | Purpose |
| --- | --- | --- | --- |
| Account | Email Routing Addresses | Read | List destination addresses when **Sync from Cloudflare** is clicked |
| Zone | Zone | Read | List account zones for domain sync |
| Zone | Email Routing Rules | Read | Read each zone's catch-all rule for domain sync |

Set this token as `CLOUDFLARE_EMAIL_ROUTING_API_TOKEN` when running `pnpm deploy:secret`. The command stores it in `maskly-app` as the Worker secret `EMAIL_ROUTING_API_TOKEN`. Do not manually add either token as a plain Worker binding.

## 2. Create D1 and R2

maskly needs one D1 database and one R2 bucket (the examples below use `maskly` and `maskly-failed-mails`, which can be renamed). Keep the R2 bucket private.

Create them in the Cloudflare dashboard or from the repository root:

```sh
pnpm --filter @maskly/app-worker exec wrangler d1 create maskly
pnpm --filter @maskly/app-worker exec wrangler r2 bucket create maskly-failed-mails
```

If Wrangler offers to add either resource to `wrangler.jsonc`, answer **No**. Both Workers already define the required bindings:

| Resource | Binding used by the code |
| --- | --- |
| D1 database | `DB` |
| R2 bucket | `FAILED_MAILS` |

Record the D1 `database_id` (UUID) and the R2 bucket name (not an ID). Tables are created by the migration step below.

## 3. Prepare the Chrome extension origin (optional)

`CHROME_EXTENSION_ORIGIN` controls the CORS response header on `/api/extension/*` (it is **not** an authentication check—Access enforces authentication in Step 10). Because the deployment config script requires a non-empty value for every deployment command (including `pnpm deploy:db`):

- **To use the extension right away**, obtain its unpacked extension ID:
  - Either extract `maskly-extension-<tag>-chrome.zip` from GitHub Releases, or build from source with `pnpm --filter @maskly/extension build` (output: `apps/extension/.output/chrome-mv3`).
  - Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the extension directory.
  - Copy its ID and form `chrome-extension://<extension-id>`.
- **To skip the extension for now**, set `CHROME_EXTENSION_ORIGIN=chrome-extension://unused` and skip Step 10 until you install the extension. When you add it later, update `CHROME_EXTENSION_ORIGIN` (and the GitHub Actions variable if applicable) and re-run `pnpm deploy:app`.

## 4. Configure the deployment environment

Create the root `.env` from the template (ignored by Git; never commit it):

```sh
cp .env.example .env
# PowerShell: Copy-Item .env.example .env
```

Fill in the resource values and runtime token. Leave `CLOUDFLARE_API_TOKEN` empty or omit it when using `wrangler login`:

```dotenv
# Optional locally after wrangler login; required for GitHub Actions
CLOUDFLARE_API_TOKEN=
# Required when running pnpm deploy:secret
CLOUDFLARE_EMAIL_ROUTING_API_TOKEN=...
CLOUDFLARE_ACCOUNT_ID=...
CLOUDFLARE_D1_DATABASE_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
CLOUDFLARE_R2_BUCKET_NAME=maskly-failed-mails
CHROME_EXTENSION_ORIGIN=chrome-extension://your-extension-id
```

For local deployment, `.env` values override variables inherited from your shell. The root deployment commands generate ignored `.wrangler.generated.json` files from `.env`; always use the root scripts for production deployment.

## 5. Validate and deploy in order

```sh
pnpm check
pnpm deploy:db
pnpm deploy:app
pnpm deploy:secret
pnpm deploy:email
```

Running `pnpm deploy:db` again is safe (Wrangler applies only pending migrations). Run `pnpm deploy:secret` on first deployment and whenever the runtime token is rotated.

## 6. Protect with Cloudflare Access first, then attach the Custom Domain

Because `maskly-app` has no built-in authentication, configure Access **before** exposing the hostname so the UI and `/api/*` are never publicly reachable:

1. Decide the custom hostname (for example `maskly.example.com`) in a zone belonging to the same Cloudflare account.
2. Open **Zero Trust > Access controls > Applications**, choose **Create new application > Self-hosted**, and add `maskly.example.com` as the public hostname.
3. Add an **Allow** policy for the identities permitted to use maskly, then save the application.
4. Open **Workers & Pages > maskly-app > Settings > Domains & Routes** and add `maskly.example.com` as a **Custom Domain**.
5. Verify in an unauthenticated browser (or `curl`) that both `https://maskly.example.com/` and `https://maskly.example.com/api/settings` are blocked/redirected by Access, and that an allowed identity can open the app.

Never attach an unprotected route or secondary hostname to `maskly-app`.

## 7. Configure initial domains and destinations before switching mail

Before routing live mail to `maskly-email`, initialize your settings so inbound messages are not rejected with `DOMAIN_NOT_ACCEPTED` or `CATCH_ALL_NOT_CONFIGURED` (rejected messages are not saved to **Failed Inbox**):

1. Open the Access-protected web app and go to **Settings**.
2. Under **Email domains**, click **Add domain** and manually add each email domain you plan to route.
3. Under **Destinations**, click **Sync from Cloudflare** and confirm your verified forwarding addresses appear.
4. Select a default domain, default forwarding destination, and any catch-all destinations, then save.
   - In **Alias generation defaults**, enable **Number site aliases** if you want site aliases to include a site-specific incrementing number at the start of the random part (for example `example-1a2b@...`).
5. Create any aliases you already need and optionally configure sender/subject rules on the **Blocking** page.

## 8. Route inbound email to `maskly-email`

Now switch Email Routing to the deployed Worker:

1. For each email domain, open **Email > Email Routing > Routing rules**.
2. Edit the **Catch-all address**, choose **Send to a Worker**, and select `maskly-email`.
3. Enable the catch-all rule.

The deployment scripts intentionally do not touch Email Routing rules.

## 9. Verify domain sync and delivery

1. Return to **Settings > Email domains** and click **Sync from Cloudflare**. Because the catch-all rule now points to `maskly-email`, your domain(s) should be marked **verified** (required for `/aliases?siteUrl=...` auto-creation).
2. Send a test email to an active alias from an external mailbox and confirm it forwards and appears in **Receive Logs**.
3. Send a test email to an unregistered address to confirm your catch-all (or rejection) policy behaves as intended.

### Operational notes

- **Sender blocking**: Checks both the SMTP envelope sender and parsed `From` header and rejects via `setReject()` before reading the MIME body or attempting forwarding.
- **Disabled vs. Deleted aliases**: **Disabled** aliases reject mail; **Deleted** (and purged) aliases are treated like unregistered addresses and follow your catch-all setting.
- **Retention & privacy**: A daily Cron (`17 3 * * *`) deletes `receive_logs` older than 60 days. **Failed Inbox** bodies, attachment caches, and recovery sidecars in R2 are **not** auto-deleted—keep the R2 bucket private and archive/delete failed items manually. External images in **Failed Inbox** are off by default and use `no-referrer` if manually loaded (loading external images can still contact the remote host). Use **Email Metrics** in the sidebar and Cloudflare Worker logs when diagnosing delivery issues.

## 10. Configure Access for the Chrome extension (optional)

Use a dedicated Cloudflare Access **Service Auth** application scoped strictly to `/api/extension/*` so a leaked service token cannot reach the web UI or general management endpoints such as `/api/settings` (Cloudflare evaluates more specific path applications before the root hostname application):

1. Open **Zero Trust > Access controls > Service credentials > Service Tokens** and create a token for the extension. Record its **Client ID** and **Client Secret** (shown once).
2. Open **Zero Trust > Access controls > Applications** and create a second **Self-hosted** application for `<app-hostname>` with path `/api/extension/*`.
3. Add a **Service Auth** policy including the service token you just created.
4. If you initially used `chrome-extension://unused`, install the extension (Step 3), update `CHROME_EXTENSION_ORIGIN` in `.env` (and GitHub Actions variables if used), and run `pnpm deploy:app`.
5. Open the extension popup, expand **Connection**, enter **API endpoint** (`https://<app-hostname>/api`), **Access client ID**, and **Access client secret**, then click **Save** and approve Chrome's host permission prompt for your API origin.
6. Create a test alias from the popup to verify the Access policy, service token, and CORS header.

The extension stores the service token in Chrome extension storage and sends `CF-Access-Client-Id` / `CF-Access-Client-Secret` with `credentials: "omit"`. Treat the client secret as sensitive.

---

## Updating a deployment

After pulling a new version, install dependencies, validate, and run the idempotent deployment sequence:

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm deploy:db
pnpm deploy:app
pnpm deploy:secret
pnpm deploy:email
pnpm --filter @maskly/extension build
```

Reload the unpacked extension on `chrome://extensions` if you use it. Reconfigure Access only when hostnames, policies, or service tokens change; reconfigure Email Routing only when email domains or the target Worker change.

---

## GitHub Actions

### Cloudflare deployment

The `Deploy` workflow runs on tags matching `v*` and via manual **Run workflow**. Configure these values in the repository's `production` environment (or repository-wide):

| Type | Name |
| --- | --- |
| Secret | `CLOUDFLARE_API_TOKEN` |
| Secret | `CLOUDFLARE_EMAIL_ROUTING_API_TOKEN` |
| Variable | `CLOUDFLARE_ACCOUNT_ID` |
| Variable | `CLOUDFLARE_D1_DATABASE_ID` |
| Variable | `CLOUDFLARE_R2_BUCKET_NAME` |
| Variable | `CHROME_EXTENSION_ORIGIN` |

The workflow validates the repository, applies pending D1 migrations, deploys both Workers, and installs the runtime secret. Custom domains, Access applications and policies, Email Routing rules, D1/R2 creation, and destination verification remain manual Cloudflare configuration.

### Extension release

The `Release extension` workflow runs on tags matching `v*`. It builds the Chrome extension using the numeric version parsed from the tag (use semantic tags like `v0.1.0`; non-numeric tags normalize to `0.0.0`), creates a GitHub Release with generated release notes, and attaches `maskly-extension-<tag>-chrome.zip`.

Note that `Deploy` and `Release extension` run **independently** on tag push—a failing Cloudflare deployment does not prevent the extension release from publishing.

```sh
git tag v0.1.0
git push origin v0.1.0
```

Starting `Deploy` manually deploys Cloudflare resources only and does not create a GitHub Release.
