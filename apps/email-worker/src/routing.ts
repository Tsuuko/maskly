import { parseJsonArray } from "@maskly/shared/runtime";
import type { AliasRow, DestinationRow, RoutingDecision } from "./types.js";

export function parseRecipient(address: string): { localPart: string; domain: string } | null {
  const normalized = address.trim().toLowerCase();
  const separator = normalized.lastIndexOf("@");
  if (separator <= 0 || separator === normalized.length - 1) return null;
  return { localPart: normalized.slice(0, separator), domain: normalized.slice(separator + 1) };
}

export async function decideRoute(db: D1Database, localPart: string): Promise<RoutingDecision> {
  const alias = await db
    .prepare("SELECT id, local_part, status FROM aliases WHERE local_part = ? COLLATE NOCASE")
    .bind(localPart)
    .first<AliasRow>();
  if (alias?.status === "disabled") return rejected(alias.id, "disabled", "ALIAS_DISABLED");
  if (alias?.status === "deleted") return catchAllRoute(db, alias.id, "deleted");
  if (alias) {
    const destinations = await db
      .prepare(
        `SELECT d.id, d.email FROM alias_destinations ad JOIN destinations d ON d.id = ad.destination_id WHERE ad.alias_id = ? AND d.status = 'verified' ORDER BY d.email`,
      )
      .bind(alias.id)
      .all<DestinationRow>();
    return {
      aliasId: alias.id,
      aliasStatus: "registered",
      routeType: "alias",
      destinations: destinations.results,
      rejectReason: null,
    };
  }
  return catchAllRoute(db, null, "unregistered");
}

async function catchAllRoute(
  db: D1Database,
  aliasId: string | null,
  aliasStatus: "deleted" | "unregistered",
): Promise<RoutingDecision> {
  const settings = await db
    .prepare("SELECT catch_all_destination_ids FROM settings WHERE id = 1")
    .first<{ catch_all_destination_ids: string }>();
  const ids = parseJsonArray(settings?.catch_all_destination_ids);
  if (!ids.length) return rejected(aliasId, aliasStatus, "CATCH_ALL_NOT_CONFIGURED");
  const placeholders = ids.map(() => "?").join(",");
  const destinations = await db
    .prepare(
      `SELECT id, email FROM destinations WHERE status = 'verified' AND id IN (${placeholders}) ORDER BY email`,
    )
    .bind(...ids)
    .all<DestinationRow>();
  return {
    aliasId,
    aliasStatus,
    routeType: "catch_all",
    destinations: destinations.results,
    rejectReason: null,
  };
}

function rejected(
  aliasId: string | null,
  aliasStatus: "disabled" | "deleted" | "unregistered",
  rejectReason: string,
): RoutingDecision {
  return { aliasId, aliasStatus, routeType: "reject", destinations: [], rejectReason };
}
