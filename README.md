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

1. Create one D1 database and one R2 bucket.
2. Create and verify Email Routing destination addresses in Cloudflare.
3. Route the alias domain catch-all to the `maskly-email` Worker.
4. Route the `maskly-app` Worker to the web hostname and protect it with Cloudflare Access.
5. Create a Cloudflare API token that can deploy Workers, edit Worker secrets, update D1, use R2, and list Email Routing destinations.
6. Create an Access service token for the Chrome extension.

Worker config files contain placeholder resource IDs. Deployment commands generate ignored `.wrangler.generated.json` files from environment variables.

## Manual deployment

Create the root deployment environment file from the committed template, fill in the account-specific values, and deploy in order. The root `.env` is ignored by Git.

```powershell
Copy-Item .env.example .env
```

```dotenv
CLOUDFLARE_API_TOKEN=...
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

Configure repository variables `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID`, `CLOUDFLARE_R2_BUCKET_NAME`, `MASKLY_EMAIL_DOMAIN`, and `CHROME_EXTENSION_ORIGIN`. Configure `CLOUDFLARE_API_TOKEN` as a repository or production-environment secret. The workflow uploads the built Chrome extension as an artifact.
