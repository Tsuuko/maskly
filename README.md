# maskly

[English](README.md) | [日本語](README.ja.md)

Personal inbound-only email aliases built on Cloudflare Workers, D1, R2, and Email Routing.

## Development

Requirements: Node.js 24 or later and pnpm 12.

```sh
corepack enable
pnpm install
pnpm check
```

Run the App Worker on `http://localhost:8787` and the Vite UI on `http://localhost:5173` in separate terminals:

```sh
pnpm --filter @maskly/app-worker db:migrate:local
pnpm --filter @maskly/app-worker dev
pnpm --filter @maskly/web dev
```

The Web app uses MSW API mocks by default in development, so it can also run without the App Worker. Set `VITE_API_MOCKING=false` in `apps/web/.env.local` to use the real Worker API. Production builds disable API mocking by default through `apps/web/.env.production`.

## Create a site alias from a URL

Open `/aliases?siteUrl=<URL-encoded HTTP(S) URL>` on your maskly host to create a new alias automatically, without a confirmation step:

```text
/aliases?siteUrl=https%3A%2F%2Fexample.com
```

This uses **Site + random**, derives the site name and label from the URL, and applies your default domain, verified destination, site-random length, and numbering setting. The completion dialog lets you copy or delete the alias. Missing defaults or a failed request leave an editable form; creation is not retried automatically.

The `siteUrl` parameter is removed before creation to prevent replay on reload or back navigation. Opening the original link again creates another alias, even for the same site. The supplied site is not fetched.

## Production setup

maskly uses two Cloudflare Workers:

- `maskly-app` serves the web app and API. Publish it on a custom hostname and protect that hostname with Cloudflare Access.
- `maskly-email` receives the alias domain's Email Routing catch-all messages. Its `workers.dev`
  and preview URLs are also disabled in Wrangler.

Before starting, add the email domain to Cloudflare, make sure its DNS zone is active, and enable Email Routing for it. In **Email > Email Routing > Destination addresses**, add every forwarding address and complete its verification email.

### 1. Configure Cloudflare authentication

For local deployment, authenticate Wrangler with `wrangler login`. Wrangler then uses the stored OAuth credentials, so `CLOUDFLARE_API_TOKEN` does not need to be set in `.env`.

GitHub Actions and other non-interactive deployment environments cannot use `wrangler login`. For those environments, open **Cloudflare Dashboard > My Profile > API Tokens > Create Token > Create Custom Token** and create a deployment token. Set **Account Resources** to **Include > Specific account > the account that owns maskly**, then give it these account permissions:

| Permission | Access | Purpose |
| --- | --- | --- |
| Workers Scripts | Edit | Deploy both Workers and manage the App Worker secret |
| D1 | Edit | Apply the database migrations |
| Workers R2 Storage | Edit | Configure the failed-message bucket binding |

Set this token as `CLOUDFLARE_API_TOKEN` in the non-interactive deployment environment. It is used only while deploying and is not stored in either Worker. The deployment scripts do not create Email Routing rules or the App Worker custom domain, so the token does not need Email Routing rule or zone permissions for the documented setup.

The App Worker still needs a separate runtime token to synchronize destination addresses and discover accepted domains. From the same API Tokens page, create another custom token, restrict it to the maskly account, and give it exactly these account permissions:

| Permission | Access | Purpose |
| --- | --- | --- |
| Email Routing Addresses | Read | List destination addresses when **Sync from Cloudflare** is clicked |
| Zone | Read | List account zones for domain sync |
| Email Routing Rules | Read | Read each zone's catch-all rule for domain sync |

Set the runtime token as `CLOUDFLARE_EMAIL_ROUTING_API_TOKEN` when running `pnpm deploy:secret`. The command stores it in `maskly-app` under the Worker secret name `EMAIL_ROUTING_API_TOKEN`. Do not manually add either deployment environment variable as a Worker binding.

### 2. Create D1 and R2

maskly needs one D1 database and one R2 bucket. The examples use `maskly` and `maskly-failed-mails`, but the names can be changed.

Create them in the Cloudflare dashboard, or authenticate Wrangler and run these commands from the repository root:

```powershell
pnpm --filter @maskly/app-worker exec wrangler login
pnpm --filter @maskly/app-worker exec wrangler d1 create maskly
pnpm --filter @maskly/app-worker exec wrangler r2 bucket create maskly-failed-mails
```

If Wrangler offers to add either resource to `wrangler.jsonc`, answer **No**. Both Workers already contain the required bindings. If the bindings were added automatically, remove the new entries and leave exactly these existing bindings in each Worker config:

| Resource | Binding used by the code |
| --- | --- |
| D1 database | `DB` |
| R2 bucket | `FAILED_MAILS` |

Copy the D1 `database_id` printed by Wrangler, or obtain it from the D1 database page. The R2 value used below is the bucket name, not an ID. Resource creation does not create the D1 tables; the migration step does that.

### 3. Build the extension and get its ID

The App Worker only accepts extension API requests from the configured Chrome extension origin, so determine the extension ID before the first App Worker deployment:

```powershell
pnpm install
pnpm --filter @maskly/extension build
```

Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select `apps/extension/.output/chrome-mv3`. Copy the ID shown for maskly and form the origin as `chrome-extension://<extension-id>`. If Chrome assigns a different ID later, update `CHROME_EXTENSION_ORIGIN` and redeploy the App Worker.

### 4. Configure the deployment environment

Create the root `.env` from the committed template. It is ignored by Git and must not be committed:

```powershell
Copy-Item .env.example .env
```

Fill the resource values and runtime token. Leave `CLOUDFLARE_API_TOKEN` empty or remove its line when using credentials saved by `wrangler login`; set it only for token-based deployment:

```dotenv
# Optional locally after wrangler login; required for GitHub Actions
CLOUDFLARE_API_TOKEN=
# Required when running pnpm deploy:secret: Email Routing Addresses, Zone, and Email Routing Rules (Read)
CLOUDFLARE_EMAIL_ROUTING_API_TOKEN=...
CLOUDFLARE_ACCOUNT_ID=...
CLOUDFLARE_D1_DATABASE_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
CLOUDFLARE_R2_BUCKET_NAME=maskly-failed-mails
CHROME_EXTENSION_ORIGIN=chrome-extension://your-extension-id
```

The account ID is available on the Cloudflare account overview. For local deployment, `.env` values take precedence over variables inherited from the terminal. GitHub Actions uses its environment because `.env` is absent there.

The checked-in Worker configs intentionally contain placeholder account values. The root deployment commands generate ignored `.wrangler.generated.json` files from `.env`; use those commands for production instead of the package-level `deploy` or `db:migrate:remote` scripts.

### 5. Deploy in order

Run the validation first, then deploy the database, App Worker, runtime secret, and Email Worker:

```powershell
pnpm check
pnpm deploy:db
pnpm deploy:app
pnpm deploy:secret
pnpm deploy:email
```

Running `pnpm deploy:db` again is safe: Wrangler applies only migrations that have not already run. Run `pnpm deploy:secret` on the first deployment and whenever the runtime token is rotated.

### 6. Publish and protect the App Worker

Both Workers' `workers.dev` and preview URLs are disabled in their `wrangler.jsonc` files. The App
Worker still needs an explicit custom hostname:

1. Open **Workers & Pages > maskly-app > Settings > Domains & Routes**.
2. Add a **Custom Domain**, such as `maskly.example.com`, from a zone in the same account.
3. Open **Zero Trust > Access controls > Applications**, choose **Create new application**, then **Self-hosted and private > Add public hostname** for that hostname.
4. Add an **Allow** policy for the identities that may use the web app, then create the application.
5. Confirm an unauthenticated browser is redirected to Access and an allowed identity can open the app.

Do not add an unprotected route to the same Worker on another hostname.

### 7. Route inbound email

After `maskly-email` has been deployed:

1. Open **Email > Email Routing > Routing rules** for your email domain.
2. Edit the catch-all address, choose **Send to a Worker**, and select `maskly-email`.
3. Enable the catch-all rule.

The deployment scripts deliberately do not modify this rule. A message sent to an unregistered recipient is handled according to the catch-all destinations selected later in maskly settings.

### 8. Configure Access for the extension

The extension uses a Cloudflare Access service token; this is separate from both API tokens created earlier.

1. Open **Zero Trust > Access controls > Service credentials > Service Tokens**.
2. Create a dedicated service token, choose an appropriate expiration, and record its **Client ID** and **Client Secret**. The secret may be shown only once.
3. Add a **Service Auth** policy to the `maskly-app` Access application with that service token as an Include rule.
4. Open the extension settings and enter `https://<app-hostname>/api`, the Client ID, and the Client Secret.

The extension stores these credentials in Chrome extension storage and sends them as `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers. Treat the client secret as sensitive.

### 9. Finish setup and verify delivery

1. Open the Access-protected web app and go to **Settings**.
2. Click **Sync from Cloudflare** and confirm the verified destination addresses appear.
3. Select a default destination and any catch-all destinations, then save. In **Alias generation defaults**, enable **Number site aliases** if new site aliases should start with a site-specific incrementing number.
4. Optionally add blocked sender email addresses or domains, one per line. A domain rule also matches its subdomains.
5. Create an alias and send a test message to it from another mailbox.
6. Confirm the message is forwarded and appears in the receive log.
7. Create an alias from the Chrome extension to verify its Access policy, API endpoint, and CORS origin.

Sender blocking checks both the SMTP envelope sender and the parsed `From` header. A match is rejected before the Worker reads the MIME body or attempts forwarding.

External images in received HTML are blocked by default in the failed-inbox viewer. Use the Email Worker metrics link in Settings and Cloudflare Worker logs when diagnosing delivery failures.

## Updating a deployment

After pulling a new version, install dependencies, validate, and run the same idempotent deployment sequence:

```powershell
pnpm install --frozen-lockfile
pnpm check
pnpm deploy:db
pnpm deploy:app
pnpm deploy:secret
pnpm deploy:email
pnpm --filter @maskly/extension build
```

Reload the unpacked extension on `chrome://extensions`. Reconfigure the Access application only when its hostname, policies, or service token changes; reconfigure Email Routing only when the email domain or target Worker changes.

## GitHub Actions

### Cloudflare deployment

The `Deploy` workflow runs for tags matching `v*` and can also be started manually with **Run workflow**. Configure these values in the repository's `production` environment (or at repository level):

| Type | Name |
| --- | --- |
| Secret | `CLOUDFLARE_API_TOKEN` |
| Secret | `CLOUDFLARE_EMAIL_ROUTING_API_TOKEN` |
| Variable | `CLOUDFLARE_ACCOUNT_ID` |
| Variable | `CLOUDFLARE_D1_DATABASE_ID` |
| Variable | `CLOUDFLARE_R2_BUCKET_NAME` |
| Variable | `CHROME_EXTENSION_ORIGIN` |

The workflow validates the repository, applies pending migrations, deploys both Workers, and installs the runtime secret. Custom domains, Access applications and policies, Email Routing rules, D1/R2 creation, and destination-address verification remain manual Cloudflare configuration.

### Extension release

The `Release extension` workflow runs only for tags matching `v*`. It builds the Chrome extension with the tag version, creates a GitHub Release with generated release notes, and attaches `maskly-extension-<tag>-chrome.zip`. It does not deploy anything to Cloudflare.

Push a version tag after the manual Cloudflare setup is complete. This triggers both the deployment and extension-release workflows:

```sh
git tag v0.1.0
git push origin v0.1.0
```

Starting `Deploy` manually deploys Cloudflare resources only and does not create a GitHub Release.
