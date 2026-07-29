export type Env = {
  DB: D1Database;
  FAILED_MAILS: R2Bucket;
  ASSETS: Fetcher;
  MASKLY_EMAIL_DOMAIN: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  EMAIL_ROUTING_API_TOKEN: string;
  CHROME_EXTENSION_ORIGIN?: string;
};

export type AppBindings = { Bindings: Env };

export type Page<T> = {
  items: T[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};
