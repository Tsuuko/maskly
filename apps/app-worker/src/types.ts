export type Env = {
  DB: D1Database;
  FAILED_MAILS: R2Bucket;
  ASSETS: Fetcher;
  CLOUDFLARE_ACCOUNT_ID: string;
  EMAIL_ROUTING_API_TOKEN: string;
  EMAIL_WORKER_NAME: string;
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
