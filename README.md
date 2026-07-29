# maskly

Personal inbound-only email aliases built on Cloudflare Workers, D1, R2, and Email Routing.

## Development

Requirements: Node.js 24 or later and pnpm 11.5.1.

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

## Cloudflare setup

1. Create a Cloudflare API token with the permissions listed below.
2. Create one D1 database and one R2 bucket as described below.
3. Create and verify Email Routing destination addresses in Cloudflare.
4. Route the alias domain catch-all to the `maskly-email` Worker.
5. Route the `maskly-app` Worker to the web hostname and protect it with Cloudflare Access. Its
   `workers.dev` and preview URLs are disabled in Wrangler so they cannot bypass Access.
6. Create an Access service token for the Chrome extension.

### Deployment API token permissions

Create a custom API token and restrict its resources to the Cloudflare account used by maskly. This token is used only by Wrangler and GitHub Actions; it is not stored in either Worker. Configure these account permissions:

| Permission | Access | Purpose |
| --- | --- | --- |
| Workers Scripts | Edit | Deploy both Workers and update the App Worker secret |
| D1 | Edit | Apply database migrations and configure the D1 binding |
| Workers R2 Storage | Edit | Configure and access the failed-message bucket |

The deployment scripts do not modify Email Routing rules. Configure the alias-domain catch-all route manually in the Cloudflare dashboard. If you later add Worker routes or custom-domain automation, the token may also need the corresponding zone or Workers Routes permission.

### Runtime destination sync token

Create a second custom API token with only **Email Routing Addresses: Read**, restricted to the same Cloudflare account. Set it as `CLOUDFLARE_EMAIL_ROUTING_API_TOKEN` in the deployment environment. The deployment script stores it in the App Worker as `EMAIL_ROUTING_API_TOKEN` and removes the legacy deployment-token secret if present.

### Chrome extension Access service token

The extension's `Access client ID` and `Access client secret` are Cloudflare Zero Trust Access service token credentials. They are not the `CLOUDFLARE_API_TOKEN` used for deployment.

1. Open Cloudflare Dashboard → **Zero Trust → Access → Service Auth → Service Tokens**.
2. Create a service token for the extension and copy its **Client ID** and **Client Secret**. The secret may only be shown once.
3. In the Access application protecting the `maskly-app` hostname, add a policy that allows this service token.
4. Enter the credentials in the extension popup's settings together with the App Worker API endpoint, for example `https://maskly.example.com/api`.

The extension sends the service token as `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers. Use a dedicated token with an appropriate expiration for the extension, and treat the client secret as sensitive.

### D1 and R2 resources

The values in `.env` only reference existing resources; deployment does not create them. Resource names are your choice, but the examples and Worker configuration use `maskly` and `maskly-failed-mails`.

Create both resources in the Cloudflare dashboard, or authenticate Wrangler and create them from the repository root:

```powershell
pnpm --filter @maskly/app-worker exec wrangler login
pnpm --filter @maskly/app-worker exec wrangler d1 create maskly
pnpm --filter @maskly/app-worker exec wrangler r2 bucket create maskly-failed-mails
```

The D1 command prints a generated `database_id`. Set that UUID and the exact R2 bucket name in the root `.env`:

```dotenv
CLOUDFLARE_D1_DATABASE_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
CLOUDFLARE_R2_BUCKET_NAME=maskly-failed-mails
```

Creating the D1 database does not create its tables. `pnpm deploy:db` applies the committed migrations after `.env` has been configured.

Worker config files contain placeholder resource IDs. Deployment commands generate ignored `.wrangler.generated.json` files from environment variables.

## Manual deployment

Create the root deployment environment file from the committed template, fill in the account-specific values, and deploy in order. The root `.env` is ignored by Git.

For manual deployment, values in the root `.env` take precedence over variables inherited from the terminal. When `.env` is absent, such as in GitHub Actions, deployment uses the existing process environment.

```powershell
Copy-Item .env.example .env
```

```dotenv
CLOUDFLARE_API_TOKEN=...
CLOUDFLARE_EMAIL_ROUTING_API_TOKEN=...
CLOUDFLARE_ACCOUNT_ID=...
CLOUDFLARE_D1_DATABASE_ID=...
CLOUDFLARE_R2_BUCKET_NAME=maskly-failed-mails
MASKLY_EMAIL_DOMAIN=alias.example.com
CHROME_EXTENSION_ORIGIN=chrome-extension://your-extension-id
```

```powershell
pnpm deploy:db
pnpm deploy:app
pnpm deploy:secret
pnpm deploy:email
pnpm --filter @maskly/extension build
```

Load `apps/extension/.output/chrome-mv3` as an unpacked Chrome extension. Configure its API endpoint and Access service token from the popup settings.

## Version-tag deployment

GitHub Actions deploys only for tags matching `v*`:

```sh
git tag v0.1.0
git push origin v0.1.0
```

Configure repository variables `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID`, `CLOUDFLARE_R2_BUCKET_NAME`, `MASKLY_EMAIL_DOMAIN`, and `CHROME_EXTENSION_ORIGIN`. Configure `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_EMAIL_ROUTING_API_TOKEN` as repository or production-environment secrets. The workflow uploads the built Chrome extension as an artifact.
