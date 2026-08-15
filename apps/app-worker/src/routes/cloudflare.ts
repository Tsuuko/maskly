import { type DestinationStatus } from "@maskly/shared";
import { randomId } from "@maskly/shared";
import { ApiError } from "../http.js";

type CloudflareAddress = { id: string; email: string; verified?: string | null; created?: string };
type CloudflareResponse<T = CloudflareAddress[]> = {
  success: boolean;
  result?: T;
  result_info?: { total_pages?: number };
  errors?: Array<{ message?: string }>;
};
type FetchFunction = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type BoundQuery = { query: string; values: unknown[] };

const DESTINATIONS_PER_UPSERT = 16;

export async function fetchCloudflareAddresses(
  accountId: string,
  apiToken: string,
  fetcher: FetchFunction = fetch,
): Promise<CloudflareAddress[]> {
  const addresses = new Map<string, CloudflareAddress>();
  let page = 1;
  for (;;) {
    const url = new URL(
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/email/routing/addresses`,
    );
    url.searchParams.set("page", String(page));
    const response = await fetcher(url, {
      headers: { Authorization: `Bearer ${apiToken}` },
    });
    const payload = await response.json<CloudflareResponse>();
    if (!response.ok || !payload.success || !payload.result) {
      throw new ApiError(
        500,
        "DESTINATION_SYNC_FAILED",
        payload.errors?.[0]?.message ?? "Cloudflare destination sync failed.",
      );
    }
    for (const address of payload.result) addresses.set(address.email.toLowerCase(), address);
    const totalPages = payload.result_info?.total_pages;
    if (totalPages === undefined) break;
    if (!Number.isSafeInteger(totalPages) || totalPages < 0) {
      throw new ApiError(500, "DESTINATION_SYNC_FAILED", "Cloudflare returned invalid pagination.");
    }
    if (totalPages <= page) break;
    page++;
  }
  return [...addresses.values()];
}

type CloudflareZone = { id: string; name: string };
type CatchAllRule = { enabled?: boolean; actions?: Array<{ type: string; value?: string[] }> };

// Domains whose enabled catch-all rule forwards to this worker, discovered by
// listing the account's zones and inspecting each catch-all action.
export async function fetchRoutingDomains(
  accountId: string,
  workerName: string,
  apiToken: string,
  fetcher: FetchFunction = fetch,
): Promise<string[]> {
  const zones: CloudflareZone[] = [];
  let page = 1;
  for (;;) {
    const url = new URL("https://api.cloudflare.com/client/v4/zones");
    url.searchParams.set("account.id", accountId);
    url.searchParams.set("page", String(page));
    url.searchParams.set("per_page", "50");
    const response = await fetcher(url, { headers: { Authorization: `Bearer ${apiToken}` } });
    const payload = await response.json<CloudflareResponse<CloudflareZone[]>>();
    if (!response.ok || !payload.success || !payload.result) {
      throw new ApiError(
        500,
        "DOMAIN_SYNC_FAILED",
        payload.errors?.[0]?.message ?? "Cloudflare zone lookup failed.",
      );
    }
    zones.push(...payload.result);
    const totalPages = payload.result_info?.total_pages;
    if (totalPages === undefined || totalPages <= page) break;
    page++;
  }

  const domains: string[] = [];
  for (const zone of zones) {
    const url = `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(zone.id)}/email/routing/rules/catch_all`;
    const response = await fetcher(url, { headers: { Authorization: `Bearer ${apiToken}` } });
    if (response.status === 404) continue; // email routing not configured for this zone
    const payload = await response.json<CloudflareResponse<CatchAllRule>>();
    if (!response.ok || !payload.success || !payload.result) {
      throw new ApiError(
        500,
        "DOMAIN_SYNC_FAILED",
        payload.errors?.[0]?.message ??
          `catch-all lookup for zone ${zone.id} failed (HTTP ${response.status}).`,
      );
    }
    const rule = payload.result;
    if (
      rule.enabled &&
      rule.actions?.some((action) => action.type === "worker" && action.value?.includes(workerName))
    ) {
      domains.push(zone.name.toLowerCase());
    }
  }
  return domains;
}

export function destinationSyncQueries(
  addresses: CloudflareAddress[],
  syncedAt: string,
): BoundQuery[] {
  const queries: BoundQuery[] = [
    {
      query: "UPDATE destinations SET status = 'unavailable', updated_at = ?, last_synced_at = ?",
      values: [syncedAt, syncedAt],
    },
  ];
  for (let offset = 0; offset < addresses.length; offset += DESTINATIONS_PER_UPSERT) {
    const chunk = addresses.slice(offset, offset + DESTINATIONS_PER_UPSERT);
    const rows = chunk.map(() => "(?, ?, ?, ?, ?, ?)").join(", ");
    queries.push({
      query: `INSERT INTO destinations (id, cloudflare_address_id, email, status, last_synced_at, updated_at) VALUES ${rows} ON CONFLICT(email) DO UPDATE SET cloudflare_address_id = excluded.cloudflare_address_id, status = excluded.status, last_synced_at = excluded.last_synced_at, updated_at = excluded.updated_at`,
      values: chunk.flatMap((address) => {
        const status: DestinationStatus = address.verified ? "verified" : "pending";
        return [
          randomId("dst"),
          address.id,
          address.email.toLowerCase(),
          status,
          syncedAt,
          syncedAt,
        ];
      }),
    });
  }
  return queries;
}
