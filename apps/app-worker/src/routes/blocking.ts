import {
  MAX_BLOCKED_SENDERS_PER_TYPE,
  normalizeBlockedSenderAddress,
  normalizeBlockedSenderDomain,
  normalizeSubjectPattern,
  parseJsonArray,
  validateBlockedSenderAddress,
  validateBlockedSenderDomain,
  validateSubjectPattern,
} from "@maskly/shared";
import { Hono } from "hono";
import { ApiError, asRecord, ok } from "../http.js";
import type { AppBindings } from "../types.js";

export const blockingRoutes = new Hono<AppBindings>();

blockingRoutes.get("/blocking", async (c) => {
  const settings = await c.env.DB.prepare(
    "SELECT blocked_sender_addresses, blocked_sender_domains, blocked_subject_patterns, all_blocked_subject_patterns FROM settings WHERE id = 1",
  ).first<{
    blocked_sender_addresses: string;
    blocked_sender_domains: string;
    blocked_subject_patterns: string;
    all_blocked_subject_patterns: string;
  }>();
  if (!settings) throw new ApiError(500, "SETTINGS_MISSING", "Settings row is missing.");
  return ok(c, {
    blockedSenderAddresses: parseJsonArray(settings.blocked_sender_addresses),
    blockedSenderDomains: parseJsonArray(settings.blocked_sender_domains),
    blockedSubjectPatterns: parseJsonArray(settings.blocked_subject_patterns),
    allBlockedSubjectPatterns: parseJsonArray(settings.all_blocked_subject_patterns),
  });
});

blockingRoutes.patch("/blocking", async (c) => {
  const body = asRecord(await c.req.json<unknown>());
  const current = await c.env.DB.prepare(
    "SELECT blocked_sender_addresses, blocked_sender_domains, blocked_subject_patterns, all_blocked_subject_patterns FROM settings WHERE id = 1",
  ).first<{
    blocked_sender_addresses: string;
    blocked_sender_domains: string;
    blocked_subject_patterns: string;
    all_blocked_subject_patterns: string;
  }>();
  if (!current) throw new ApiError(500, "SETTINGS_MISSING", "Settings row is missing.");

  const blockedSenderAddresses = await blockedSenderList(
    mergeList(body.blockedSenderAddresses, current.blocked_sender_addresses),
    "address",
  );
  const blockedSenderDomains = await blockedSenderList(
    mergeList(body.blockedSenderDomains, current.blocked_sender_domains),
    "domain",
  );
  const blockedSubjectPatterns = subjectPatternList(
    body.blockedSubjectPatterns === undefined
      ? parseJsonArray(current.blocked_subject_patterns)
      : subjectPatternInput(body.blockedSubjectPatterns),
  );
  const allBlockedSubjectPatterns = subjectPatternList(
    body.allBlockedSubjectPatterns === undefined
      ? parseJsonArray(current.all_blocked_subject_patterns)
      : subjectPatternInput(body.allBlockedSubjectPatterns),
  );

  // Column names come only from this allowlist, never from request keys.
  const fields: Array<[string, string, string]> = [
    ["blockedSenderAddresses", "blocked_sender_addresses", JSON.stringify(blockedSenderAddresses)],
    ["blockedSenderDomains", "blocked_sender_domains", JSON.stringify(blockedSenderDomains)],
    ["blockedSubjectPatterns", "blocked_subject_patterns", JSON.stringify(blockedSubjectPatterns)],
    [
      "allBlockedSubjectPatterns",
      "all_blocked_subject_patterns",
      JSON.stringify(allBlockedSubjectPatterns),
    ],
  ];
  const updates = fields.filter(([key]) => body[key] !== undefined);
  await c.env.DB.prepare(
    `UPDATE settings SET ${updates.map(([, column]) => `${column} = ?, `).join("")}updated_at = ? WHERE id = 1`,
  )
    .bind(...updates.map(([, , value]) => value), new Date().toISOString())
    .run();
  return ok(c, { updated: true });
});

// Bodies omit a field to keep its stored value; otherwise it must be a string
// array, normalized through the same validation the stored values went through.
function mergeList(body: unknown, stored: string): string[] {
  return body === undefined ? parseJsonArray(stored) : blockedSenderInput(body);
}

function blockedSenderInput(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new ApiError(400, "INVALID_INPUT", "Blocked sender lists must be arrays of strings.");
  }
  if (value.length > MAX_BLOCKED_SENDERS_PER_TYPE) {
    throw new ApiError(
      400,
      "TOO_MANY_BLOCKED_SENDERS",
      `At most ${MAX_BLOCKED_SENDERS_PER_TYPE} blocked senders are allowed.`,
    );
  }
  return [...new Set(value)];
}

export async function blockedSenderList(
  values: string[],
  type: "address" | "domain",
): Promise<string[]> {
  const normalize =
    type === "address" ? normalizeBlockedSenderAddress : normalizeBlockedSenderDomain;
  const validate = type === "address" ? validateBlockedSenderAddress : validateBlockedSenderDomain;
  const normalized = [...new Set(values.map(normalize).filter(Boolean))];
  if (normalized.length > MAX_BLOCKED_SENDERS_PER_TYPE) {
    throw new ApiError(
      400,
      "TOO_MANY_BLOCKED_SENDERS",
      `At most ${MAX_BLOCKED_SENDERS_PER_TYPE} blocked sender ${type === "address" ? "addresses" : "domains"} are allowed.`,
    );
  }
  // Validate raw input so the validator and storage each normalize it only once.
  for (const value of values) {
    if (!normalize(value)) continue;
    const error = await validate(value);
    if (error) throw new ApiError(400, "INVALID_BLOCKED_SENDER", `${value}: ${error}`);
  }
  return normalized.sort();
}

export function subjectPatternInput(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new ApiError(400, "INVALID_INPUT", "blockedSubjectPatterns must be an array of strings.");
  }
  if (value.length > MAX_BLOCKED_SENDERS_PER_TYPE) {
    throw new ApiError(
      400,
      "TOO_MANY_BLOCKED_SENDERS",
      `At most ${MAX_BLOCKED_SENDERS_PER_TYPE} subject patterns are allowed.`,
    );
  }
  return [...new Set(value)];
}

export function subjectPatternList(values: string[]): string[] {
  for (const value of values) {
    if (!value.trim()) continue;
    const error = validateSubjectPattern(value);
    if (error) throw new ApiError(400, "INVALID_BLOCKED_SUBJECT", error);
  }
  const normalized = [...new Set(values.map(normalizeSubjectPattern).filter(Boolean))];
  if (normalized.length > MAX_BLOCKED_SENDERS_PER_TYPE) {
    throw new ApiError(
      400,
      "TOO_MANY_BLOCKED_SUBJECT",
      `At most ${MAX_BLOCKED_SENDERS_PER_TYPE} subject patterns are allowed.`,
    );
  }
  return normalized.sort();
}
