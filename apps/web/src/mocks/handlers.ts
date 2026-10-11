import {
  type NumberingSite,
  ALIAS_STATUSES,
  type Alias,
  type AliasStatus,
  type ReceiveLog,
  aliasLocalPartError,
  GENERATION_MODES,
  type GenerationMode,
  generateLocalPart,
  MAX_BLOCKED_SENDERS_PER_TYPE,
  normalizeBlockedSenderAddress,
  normalizeBlockedSenderDomain,
  normalizeDomain,
  normalizeLocalPart,
  normalizeSubjectPattern,
  randomId,
  validateAliasCreation,
  validateBlockedSenderAddress,
  validateBlockedSenderDomain,
  validateDomain,
  validateLocalPart,
  validateRandomLength,
  validateSubjectPattern,
} from "@maskly/shared";
import { subjectSearchText } from "@maskly/shared/subject";
import { siteKeyFromUrlSync } from "@maskly/shared/site-key";
import { HttpResponse, http } from "msw";
import { mockState } from "./state.js";

const API = "*/api";
const FAILED_STATUSES = ["unread", "read", "archived"] as const;

type JsonRecord = Record<string, unknown>;

function ok<T>(data: T, status: 200 | 201 = 200) {
  return HttpResponse.json({ data, error: null }, { status });
}

function fail(status: 400 | 404 | 409, code: string, message: string) {
  return HttpResponse.json({ data: null, error: { code, message } }, { status });
}

function empty() {
  return new HttpResponse(null, { status: 204 });
}

async function bodyOf(request: Request): Promise<JsonRecord | null> {
  try {
    const body: unknown = await request.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as JsonRecord) : null;
  } catch {
    return null;
  }
}

function requestUrl(request: Request): URL | null {
  try {
    return new URL(request.url);
  } catch {
    return null;
  }
}

function pageParams(url: URL) {
  const parse = (name: string, fallback: number, max: number) => {
    const value = Number(url.searchParams.get(name));
    return Number.isInteger(value) && value >= 1 && value <= max ? value : fallback;
  };
  const page = parse("page", 1, 1_000_000);
  const limit = parse("limit", 50, 100);
  return { page, limit };
}

function paged<T>(items: T[], url: URL) {
  const { page, limit } = pageParams(url);
  const total = items.length;
  const offset = (page - 1) * limit;
  return {
    items: items.slice(offset, offset + limit),
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit),
  };
}

type MockLogCursor = { receivedAt: string; id: string };

function isValidLogCursor(cursor: MockLogCursor) {
  const date = new Date(cursor.receivedAt);
  return (
    cursor.receivedAt.length <= 64 &&
    !Number.isNaN(date.valueOf()) &&
    date.toISOString() === cursor.receivedAt &&
    /^[A-Za-z0-9_-]{1,128}$/.test(cursor.id)
  );
}

function encodeLogCursor(log: Pick<ReceiveLog, "receivedAt" | "id">) {
  return btoa(JSON.stringify({ receivedAt: log.receivedAt, id: log.id }))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function decodeLogCursor(value: string | null): MockLogCursor | null | undefined {
  if (value === null) return null;
  try {
    const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const decoded: unknown = JSON.parse(atob(padded));
    if (
      !decoded ||
      typeof decoded !== "object" ||
      typeof (decoded as { receivedAt?: unknown }).receivedAt !== "string" ||
      typeof (decoded as { id?: unknown }).id !== "string" ||
      !(decoded as { receivedAt: string }).receivedAt ||
      !(decoded as { id: string }).id
    ) {
      return undefined;
    }
    const cursor = {
      receivedAt: (decoded as { receivedAt: string }).receivedAt,
      id: (decoded as { id: string }).id,
    };
    return isValidLogCursor(cursor) ? cursor : undefined;
  } catch {
    return undefined;
  }
}

function logPaged(items: ReceiveLog[], url: URL) {
  const limit = pageParams(url).limit;
  const cursor = decodeLogCursor(url.searchParams.get("cursor"));
  if (cursor === undefined) return null;
  const sorted = [...items].sort(
    (left, right) =>
      right.receivedAt.localeCompare(left.receivedAt) || right.id.localeCompare(left.id),
  );
  const filtered = cursor
    ? sorted.filter(
        (log) =>
          log.receivedAt < cursor.receivedAt ||
          (log.receivedAt === cursor.receivedAt && log.id < cursor.id),
      )
    : sorted;
  const page = filtered.slice(0, limit + 1);
  const visible = page.slice(0, limit);
  return {
    items: visible,
    nextCursor: page.length > limit ? encodeLogCursor(visible.at(-1)!) : null,
  };
}

function includes(value: string | null | undefined, query: string) {
  return value?.toLocaleLowerCase().includes(query) ?? false;
}

function selectedDestinations(ids: string[]) {
  return mockState.settings.destinations.filter((destination) => ids.includes(destination.id));
}

function verifiedDestinationIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return null;
  const ids = [...new Set(value)];
  const verified = selectedDestinations(ids).filter(
    (destination) => destination.status === "verified",
  );
  return verified.length === ids.length ? ids : null;
}

function optionalString(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  return typeof value === "string" ? value.trim() : undefined;
}

async function blockedSenderArray(
  value: unknown,
  type: "address" | "domain",
): Promise<string[] | null> {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return null;
  const normalize =
    type === "address" ? normalizeBlockedSenderAddress : normalizeBlockedSenderDomain;
  const validate = type === "address" ? validateBlockedSenderAddress : validateBlockedSenderDomain;
  const normalized = [...new Set(value.map(normalize).filter(Boolean))];
  if (normalized.length > MAX_BLOCKED_SENDERS_PER_TYPE) return null;
  for (const item of normalized) {
    if (await validate(item)) return null;
  }
  return normalized.sort();
}

function subjectPatternArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) return null;
  if (value.some((item) => item.trim() && validateSubjectPattern(item))) return null;
  const normalized = [...new Set(value.map(normalizeSubjectPattern).filter(Boolean))];
  if (
    normalized.length > MAX_BLOCKED_SENDERS_PER_TYPE ||
    normalized.some((item) => validateSubjectPattern(item))
  ) {
    return null;
  }
  return normalized.sort();
}

function invalidOptionalString(body: JsonRecord, fields: readonly string[]) {
  return fields.find((field) => {
    const value = body[field];
    return value !== undefined && value !== null && typeof value !== "string";
  });
}

function aliasById(id: string) {
  return mockState.aliases.find((alias) => alias.id === id);
}

function defaultDomain() {
  return (
    mockState.settings.domains.find((domain) => domain.isDefault)?.domain ??
    mockState.settings.domains[0]?.domain ??
    ""
  );
}

// Domains the mock pretends Cloudflare confirms via catch-all. Domains outside
// this set are flagged unverified after a sync.
const MOCK_VERIFIED_DOMAINS = ["alias.maskly.test", "extra.example.com", "synced.example.com"];

function resolveDomain(body: JsonRecord) {
  const requested = typeof body.domain === "string" ? body.domain : null;
  if (requested) {
    const found = mockState.settings.domains.find(
      (domain) => domain.domain.toLowerCase() === requested.toLowerCase(),
    );
    if (found) return found.domain;
  }
  return defaultDomain();
}

function siteNumberingRows(): NumberingSite[] {
  const siteKeys = new Set([
    ...Object.keys(mockState.siteNumbering),
    ...mockState.aliases
      .map((alias) => alias.siteKey)
      .filter((siteKey): siteKey is string => !!siteKey),
  ]);
  return [...siteKeys]
    .sort((left, right) => left.localeCompare(right))
    .map((siteKey) => {
      const aliases = mockState.aliases.filter((alias) => alias.siteKey === siteKey);
      const state = mockState.siteNumbering[siteKey];
      return {
        siteKey,
        aliasCount: aliases.length,
        nextNumber: state?.nextNumber ?? 1,
        updatedAt: state?.updatedAt ?? aliases[0]?.updatedAt ?? new Date().toISOString(),
      };
    });
}

function pagedNumberingRows(request: Request) {
  const url = requestUrl(request);
  if (!url) return fail(400, "INVALID_URL", "Request URL is invalid.");
  const q = url.searchParams.get("q")?.trim().toLocaleLowerCase() ?? "";
  const all = siteNumberingRows().filter((site) => site.siteKey.toLocaleLowerCase().includes(q));
  return ok(paged(all, url));
}

function failedById(id: string) {
  return mockState.failedItems.find((item) => item.id === id);
}
function csvCell(value: unknown) {
  // eslint-disable-next-line @typescript-eslint/no-base-to-string -- mock state values are scalars or null
  return `"${(value == null ? "" : String(value)).replaceAll('"', '""')}"`;
}

export const handlers = [
  http.get(`${API}/settings`, () => ok(mockState.settings)),

  http.patch(`${API}/settings`, async ({ request }) => {
    const body = await bodyOf(request);
    if (!body) return fail(400, "INVALID_BODY", "Request body must be a JSON object.");
    const mode = body.defaultGenerationMode ?? mockState.settings.defaultGenerationMode;
    if (typeof mode !== "string" || !GENERATION_MODES.includes(mode as GenerationMode)) {
      return fail(400, "INVALID_GENERATION_MODE", "Invalid default generation mode.");
    }
    const siteLength = body.defaultSiteRandomLength ?? mockState.settings.defaultSiteRandomLength;
    const randomLength = body.defaultRandomLength ?? mockState.settings.defaultRandomLength;
    if (
      typeof siteLength !== "number" ||
      typeof randomLength !== "number" ||
      validateRandomLength(siteLength) ||
      validateRandomLength(randomLength)
    ) {
      return fail(400, "INVALID_RANDOM_LENGTH", "Random lengths must be between 4 and 32.");
    }
    const incrementalPrefix =
      body.defaultIncrementalPrefix ?? mockState.settings.defaultIncrementalPrefix;
    if (typeof incrementalPrefix !== "boolean") {
      return fail(400, "INVALID_INPUT", "defaultIncrementalPrefix must be a boolean.");
    }
    const blockedSenderAddresses =
      body.blockedSenderAddresses === undefined
        ? mockState.settings.blockedSenderAddresses
        : await blockedSenderArray(body.blockedSenderAddresses, "address");
    const blockedSenderDomains =
      body.blockedSenderDomains === undefined
        ? mockState.settings.blockedSenderDomains
        : await blockedSenderArray(body.blockedSenderDomains, "domain");
    if (!blockedSenderAddresses || !blockedSenderDomains) {
      return fail(400, "INVALID_BLOCKED_SENDER", "Invalid blocked sender list.");
    }
    if (
      body.defaultDestinationId !== undefined &&
      body.defaultDestinationId !== null &&
      typeof body.defaultDestinationId !== "string"
    ) {
      return fail(400, "INVALID_INPUT", "defaultDestinationId must be a string or null.");
    }
    if (
      body.catchAllDestinationIds !== undefined &&
      (!Array.isArray(body.catchAllDestinationIds) ||
        !body.catchAllDestinationIds.every((id) => typeof id === "string"))
    ) {
      return fail(400, "INVALID_INPUT", "catchAllDestinationIds must be an array of strings.");
    }
    const defaultId =
      body.defaultDestinationId === undefined
        ? mockState.settings.defaultDestinationId
        : optionalString(body.defaultDestinationId);
    const catchAllIds =
      body.catchAllDestinationIds === undefined
        ? mockState.settings.catchAllDestinationIds
        : [...new Set(body.catchAllDestinationIds as string[])];
    const selectedIds = [
      ...new Set([...(typeof defaultId === "string" ? [defaultId] : []), ...catchAllIds]),
    ];
    if (verifiedDestinationIds(selectedIds) === null) {
      return fail(400, "DESTINATION_NOT_VERIFIED", "Every selected destination must be verified.");
    }
    mockState.settings = {
      ...mockState.settings,
      defaultDestinationId: typeof defaultId === "string" ? defaultId : null,
      catchAllDestinationIds: catchAllIds,
      defaultGenerationMode: mode as GenerationMode,
      defaultSiteRandomLength: siteLength,
      defaultRandomLength: randomLength,
      defaultIncrementalPrefix: incrementalPrefix,
      blockedSenderAddresses,
      blockedSenderDomains,
    };
    return ok({ updated: true });
  }),

  http.get(`${API}/blocking`, () => {
    const {
      blockedSenderAddresses,
      blockedSenderDomains,
      blockedSubjectPatterns,
      allBlockedSubjectPatterns,
    } = mockState.settings;
    return ok({
      blockedSenderAddresses,
      blockedSenderDomains,
      blockedSubjectPatterns,
      allBlockedSubjectPatterns,
    });
  }),

  http.patch(`${API}/blocking`, async ({ request }) => {
    const body = await bodyOf(request);
    if (!body) return fail(400, "INVALID_BODY", "Request body must be a JSON object.");
    const blockedSenderAddresses =
      body.blockedSenderAddresses === undefined
        ? mockState.settings.blockedSenderAddresses
        : await blockedSenderArray(body.blockedSenderAddresses, "address");
    const blockedSenderDomains =
      body.blockedSenderDomains === undefined
        ? mockState.settings.blockedSenderDomains
        : await blockedSenderArray(body.blockedSenderDomains, "domain");
    const blockedSubjectPatterns =
      body.blockedSubjectPatterns === undefined
        ? mockState.settings.blockedSubjectPatterns
        : subjectPatternArray(body.blockedSubjectPatterns);
    const allBlockedSubjectPatterns =
      body.allBlockedSubjectPatterns === undefined
        ? mockState.settings.allBlockedSubjectPatterns
        : subjectPatternArray(body.allBlockedSubjectPatterns);
    if (
      !blockedSenderAddresses ||
      !blockedSenderDomains ||
      !blockedSubjectPatterns ||
      !allBlockedSubjectPatterns
    ) {
      return fail(400, "INVALID_BLOCKED_SENDER", "Invalid blocking list.");
    }
    mockState.settings = {
      ...mockState.settings,
      blockedSenderAddresses,
      blockedSenderDomains,
      blockedSubjectPatterns,
      allBlockedSubjectPatterns,
    };
    return ok({ updated: true });
  }),

  http.post(`${API}/destinations/sync`, () => {
    const syncedAt = new Date().toISOString();
    mockState.settings.lastDestinationSyncAt = syncedAt;
    return ok({ syncedAt, count: mockState.settings.destinations.length });
  }),

  http.post(`${API}/domains`, async ({ request }) => {
    const body = await bodyOf(request);
    if (!body) return fail(400, "INVALID_BODY", "Request body must be a JSON object.");
    if (typeof body.domain !== "string" || !body.domain.trim())
      return fail(400, "INVALID_INPUT", "domain must be a non-empty string.");
    const domain = body.domain.trim().toLowerCase();
    if (mockState.settings.domains.some((entry) => entry.domain === domain))
      return fail(409, "DOMAIN_ALREADY_EXISTS", "Domain already registered.");
    const now = new Date().toISOString();
    const first = mockState.settings.domains.length === 0;
    const entry = {
      id: `dom_${Math.random().toString(36).slice(2, 10)}`,
      domain,
      isDefault: first,
      verified: true,
      createdAt: now,
      updatedAt: now,
    };
    mockState.settings.domains.push(entry);
    return ok({ id: entry.id, domain }, 201);
  }),

  http.delete(`${API}/domains/:id`, ({ params }) => {
    const id = String(params.id);
    const index = mockState.settings.domains.findIndex((entry) => entry.id === id);
    const entry = index === -1 ? undefined : mockState.settings.domains[index];
    if (!entry) return fail(404, "DOMAIN_NOT_FOUND", "Domain not found.");
    if (mockState.settings.domains.length <= 1)
      return fail(400, "LAST_DOMAIN", "At least one domain must remain.");
    const wasDefault = entry.isDefault;
    mockState.settings.domains.splice(index, 1);
    const next = mockState.settings.domains[0];
    if (wasDefault && next) next.isDefault = true;
    return ok({ deleted: true });
  }),

  http.patch(`${API}/domains/:id`, ({ params }) => {
    const id = String(params.id);
    const entry = mockState.settings.domains.find((item) => item.id === id);
    if (!entry) return fail(404, "DOMAIN_NOT_FOUND", "Domain not found.");
    for (const item of mockState.settings.domains) item.isDefault = item.id === id;
    return ok({ updated: true });
  }),

  http.post(`${API}/domains/sync`, () => {
    const now = new Date().toISOString();
    const confirmed = new Set(MOCK_VERIFIED_DOMAINS);
    let added = 0;
    for (const entry of mockState.settings.domains) {
      entry.verified = confirmed.has(entry.domain);
    }
    for (const domain of MOCK_VERIFIED_DOMAINS) {
      if (!mockState.settings.domains.some((entry) => entry.domain === domain)) {
        mockState.settings.domains.push({
          id: `dom_${Math.random().toString(36).slice(2, 10)}`,
          domain,
          isDefault: false,
          verified: true,
          createdAt: now,
          updatedAt: now,
        });
        added += 1;
      }
    }
    return ok({
      syncedAt: now,
      count: MOCK_VERIFIED_DOMAINS.length,
      added,
    });
  }),

  http.get(`${API}/aliases/export`, ({ request }) => {
    const url = requestUrl(request);
    if (!url) return fail(400, "INVALID_URL", "Request URL is invalid.");
    const statuses = (url.searchParams.get("status") ?? "active,disabled,deleted")
      .split(",")
      .filter((status): status is AliasStatus => ALIAS_STATUSES.includes(status as AliasStatus));
    if (!statuses.length)
      return fail(400, "INVALID_STATUS", "At least one valid status is required.");
    const aliases = mockState.aliases.filter((alias) => statuses.includes(alias.status));
    if ((url.searchParams.get("format") ?? "json") !== "csv") {
      return new HttpResponse(JSON.stringify(aliases, null, 2), {
        headers: {
          "Content-Type": "application/json",
          "Content-Disposition": 'attachment; filename="maskly-aliases.json"',
        },
      });
    }
    const csv = [
      "alias,label,site_url,status,destinations,received_count,last_received_at,created_at",
      ...aliases.map((alias) =>
        [
          alias.fullAddress,
          alias.label,
          alias.siteUrl,
          alias.status,
          alias.destinations.map((destination) => destination.email).join(";"),
          alias.receiveCount,
          alias.lastReceivedAt,
          alias.createdAt,
        ]
          .map(csvCell)
          .join(","),
      ),
    ].join("\n");
    return new HttpResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="maskly-aliases.csv"',
      },
    });
  }),

  http.get(`${API}/aliases`, ({ request }) => {
    const url = requestUrl(request);
    if (!url) return fail(400, "INVALID_URL", "Request URL is invalid.");
    const statuses = (url.searchParams.get("status") ?? "active")
      .split(",")
      .filter((status): status is AliasStatus => ALIAS_STATUSES.includes(status as AliasStatus));
    if (!statuses.length)
      return fail(400, "INVALID_STATUS", "At least one valid status is required.");
    const query = url.searchParams.get("q")?.trim().toLocaleLowerCase();
    const localPart = url.searchParams.get("local_part")?.trim().toLowerCase();
    const siteKey = url.searchParams.get("site_key");
    const destinationId = url.searchParams.get("destination_id");
    const aliases = mockState.aliases
      .filter((alias) => statuses.includes(alias.status))
      .filter((alias) => !localPart || alias.localPart.toLowerCase().includes(localPart))
      .filter((alias) => !siteKey || alias.siteKey === siteKey)
      .filter((alias) => !destinationId || alias.destinationIds.includes(destinationId))
      .filter(
        (alias) =>
          !query ||
          [alias.localPart, alias.label, alias.siteUrl, alias.note].some((value) =>
            includes(value, query),
          ) ||
          alias.destinations.some((destination) => includes(destination.email, query)),
      )
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    if (url.searchParams.get("sort") !== "oldest") aliases.reverse();
    return ok(paged(aliases, url));
  }),

  http.get(`${API}/aliases/numbering`, ({ request }) => pagedNumberingRows(request)),

  http.patch(`${API}/aliases/numbering/:siteKey`, async ({ params, request }) => {
    const siteKey = String(params.siteKey);
    const body = await bodyOf(request);
    if (!body) return fail(400, "INVALID_BODY", "Request body must be a JSON object.");
    const nextNumber = body.nextNumber;
    if (typeof nextNumber !== "number" || !Number.isSafeInteger(nextNumber) || nextNumber < 1) {
      return fail(400, "INVALID_NUMBER", "Next number must be a positive integer.");
    }
    const knownSite =
      Object.hasOwn(mockState.siteNumbering, siteKey) ||
      mockState.aliases.some((alias) => alias.siteKey === siteKey);
    if (!knownSite) return fail(404, "SITE_NOT_FOUND", "Site not found.");
    const updatedAt = new Date().toISOString();
    mockState.siteNumbering[siteKey] = { nextNumber, updatedAt };
    const row = siteNumberingRows().find((item) => item.siteKey === siteKey);
    return row ? ok(row) : fail(404, "SITE_NOT_FOUND", "Site not found.");
  }),

  http.delete(`${API}/aliases/numbering/:siteKey`, () =>
    fail(404, "NOT_FOUND", "Numbering counters can only be reset with PATCH."),
  ),

  http.post(`${API}/aliases`, async ({ request }) => {
    const body = await bodyOf(request);
    if (!body) return fail(400, "INVALID_BODY", "Request body must be a JSON object.");
    const validated = validateAliasCreation(body, siteKeyFromUrlSync);
    if ("error" in validated) {
      const { status, code, message } = validated.error;
      return fail(status, code, message);
    }
    const input = validated.input;
    const destinations = selectedDestinations(input.destinationIds);
    if (
      destinations.filter((destination) => destination.status === "verified").length !==
      input.destinationIds.length
    ) {
      return fail(400, "DESTINATION_NOT_VERIFIED", "Every selected destination must be verified.");
    }
    const incrementalPrefix =
      input.incrementalPrefix ?? mockState.settings.defaultIncrementalPrefix;
    let sequence: number | undefined;
    if (input.sequenceKey && incrementalPrefix) {
      sequence = mockState.siteNumbering[input.sequenceKey]?.nextNumber ?? 1;
      mockState.siteNumbering[input.sequenceKey] = {
        nextNumber: sequence + 1,
        updatedAt: new Date().toISOString(),
      };
    }
    let localPart: string;
    try {
      localPart =
        input.mode === "manual"
          ? normalizeLocalPart(input.localPart ?? "")
          : generateLocalPart(input.mode, {
              ...(input.siteName === undefined ? {} : { siteName: input.siteName }),
              randomLength: input.randomLength ?? 12,
              ...(sequence === undefined ? {} : { sequence }),
            });
    } catch (error) {
      const failure = aliasLocalPartError(error);
      return fail(failure.status, failure.code, failure.message);
    }
    const validationError = validateLocalPart(localPart);
    if (validationError) return fail(400, "INVALID_LOCAL_PART", validationError);
    const domain = resolveDomain(body);
    if (
      mockState.aliases.some((alias) => alias.localPart === localPart && alias.domain === domain)
    ) {
      return fail(409, "ALIAS_ALREADY_EXISTS", "Alias already exists.");
    }
    const now = new Date().toISOString();
    const alias: Alias = {
      id: randomId("als"),
      localPart,
      domain,
      fullAddress: `${localPart}@${domain}`,
      label: input.label,
      siteUrl: input.siteUrl,
      siteKey: input.siteKey,
      note: input.note,
      blockedSubjectPatterns: input.blockedSubjectPatterns,
      status: "active",
      generationMode: input.mode,
      randomLength: input.randomLength,
      destinationIds: input.destinationIds,
      destinations,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      lastReceivedAt: null,
      receiveCount: 0,
    };
    mockState.aliases.unshift(alias);
    return ok(alias, 201);
  }),

  http.get(`${API}/aliases/:id`, ({ params }) => {
    const alias = aliasById(String(params.id));
    return alias ? ok(alias) : fail(404, "ALIAS_NOT_FOUND", "Alias not found.");
  }),

  http.patch(`${API}/aliases/:id`, async ({ params, request }) => {
    const alias = aliasById(String(params.id));
    if (!alias) return fail(404, "ALIAS_NOT_FOUND", "Alias not found.");
    const body = await bodyOf(request);
    if (!body) return fail(400, "INVALID_BODY", "Request body must be a JSON object.");
    const invalidField = invalidOptionalString(body, [
      "localPart",
      "label",
      "siteUrl",
      "siteKey",
      "note",
    ]);
    if (invalidField)
      return fail(400, "INVALID_INPUT", `${invalidField} must be a string or null.`);
    let nextStatus = alias.status;
    let nextDeletedAt = alias.deletedAt;
    let nextLocalPart = alias.localPart;
    if (body.localPart !== undefined) {
      nextLocalPart = normalizeLocalPart(typeof body.localPart === "string" ? body.localPart : "");
      const validationError = validateLocalPart(nextLocalPart);
      if (validationError) return fail(400, "INVALID_LOCAL_PART", validationError);
      if (
        mockState.aliases.some(
          (item) =>
            item.id !== alias.id &&
            item.domain === alias.domain &&
            item.localPart.toLowerCase() === nextLocalPart,
        )
      ) {
        return fail(409, "ALIAS_ALREADY_EXISTS", "Alias already exists.");
      }
    }
    if (body.status !== undefined) {
      if (typeof body.status !== "string" || !ALIAS_STATUSES.includes(body.status as AliasStatus)) {
        return fail(400, "INVALID_STATUS", "Invalid alias status.");
      }
      nextStatus = body.status as AliasStatus;
      nextDeletedAt = nextStatus === "deleted" ? new Date().toISOString() : null;
    }
    let destinationIds = alias.destinationIds;
    if (body.destinationIds !== undefined) {
      const verifiedIds = verifiedDestinationIds(body.destinationIds);
      if (!verifiedIds?.length) {
        return fail(400, "DESTINATION_REQUIRED", "At least one verified destination is required.");
      }
      destinationIds = verifiedIds;
    }
    if (body.blockedSubjectPatterns !== undefined) {
      const patterns = subjectPatternArray(body.blockedSubjectPatterns);
      if (!patterns) return fail(400, "INVALID_SUBJECT_PATTERN", "Invalid subject pattern list.");
      alias.blockedSubjectPatterns = patterns;
    }
    alias.status = nextStatus;
    alias.localPart = nextLocalPart;
    alias.fullAddress = `${nextLocalPart}@${alias.domain}`;
    alias.deletedAt = nextDeletedAt;
    for (const field of ["label", "siteUrl", "siteKey", "note"] as const) {
      if (body[field] !== undefined) alias[field] = optionalString(body[field]) ?? null;
    }
    alias.destinationIds = destinationIds;
    alias.destinations = selectedDestinations(destinationIds);
    alias.updatedAt = new Date().toISOString();
    return ok(alias);
  }),

  http.delete(`${API}/aliases/:id/permanent`, ({ params }) => {
    const index = mockState.aliases.findIndex((alias) => alias.id === String(params.id));
    if (index < 0 || mockState.aliases[index]?.status !== "deleted") {
      return fail(409, "ALIAS_NOT_DELETED", "Only deleted aliases can be permanently removed.");
    }
    const [removed] = mockState.aliases.splice(index, 1);
    if (removed?.siteKey && !mockState.aliases.some((alias) => alias.siteKey === removed.siteKey)) {
      delete mockState.siteNumbering[removed.siteKey];
    }
    return empty();
  }),

  http.delete(`${API}/aliases/:id`, ({ params }) => {
    const alias = aliasById(String(params.id));
    if (!alias) return fail(404, "ALIAS_NOT_FOUND", "Alias not found.");
    const now = new Date().toISOString();
    alias.status = "deleted";
    alias.deletedAt = now;
    alias.updatedAt = now;
    return empty();
  }),

  // Block a received recipient: register the address as a disabled alias so the
  // email worker rejects future mail to it. Deleted is reserved for removal
  // with regeneration protection, so a previously deleted address is promoted
  // to disabled instead. Mirrors the app worker route.
  http.post(`${API}/logs/blocked-recipient`, async ({ request }) => {
    const body = await bodyOf(request);
    if (!body) return fail(400, "INVALID_BODY", "Request body must be a JSON object.");
    if (typeof body.rcptTo !== "string" || !body.rcptTo.trim()) {
      return fail(400, "INVALID_INPUT", "rcptTo is required.");
    }
    const normalized = body.rcptTo.trim().toLowerCase();
    const separator = normalized.lastIndexOf("@");
    if (separator <= 0 || separator === normalized.length - 1) {
      return fail(400, "INVALID_INPUT", "rcptTo must be a complete email address.");
    }
    const localPart = normalizeLocalPart(normalized.slice(0, separator));
    const domain = normalizeDomain(normalized.slice(separator + 1));
    const localPartError = validateLocalPart(localPart);
    if (localPartError) return fail(400, "INVALID_INPUT", localPartError);
    const domainError = validateDomain(domain);
    if (domainError) return fail(400, "INVALID_INPUT", domainError);
    if (!mockState.settings.domains.some((item) => item.domain.toLowerCase() === domain)) {
      return fail(409, "DOMAIN_NOT_ACCEPTED", "Domain is not an accepted email domain.");
    }
    const existing = mockState.aliases.find(
      (alias) =>
        alias.localPart.toLowerCase() === localPart && alias.domain.toLowerCase() === domain,
    );
    if (existing) {
      if (existing.status === "disabled") return empty();
      if (existing.status !== "deleted") {
        return fail(
          409,
          "ALIAS_ACTIVE",
          "This address is a live alias; manage it on the Aliases page.",
        );
      }
      existing.status = "disabled";
      existing.updatedAt = new Date().toISOString();
      return empty();
    }
    const now = new Date().toISOString();
    mockState.aliases.unshift({
      id: randomId("als"),
      localPart,
      domain,
      fullAddress: `${localPart}@${domain}`,
      label: null,
      siteUrl: null,
      siteKey: null,
      note: null,
      blockedSubjectPatterns: [],
      status: "disabled",
      generationMode: "manual",
      randomLength: null,
      destinationIds: [],
      destinations: [],
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      lastReceivedAt: null,
      receiveCount: 0,
    });
    return empty();
  }),
  http.get(`${API}/logs`, ({ request }) => {
    const url = requestUrl(request);
    if (!url) return fail(400, "INVALID_URL", "Request URL is invalid.");
    const query = url.searchParams.get("q")?.trim().toLocaleLowerCase();
    const subjectQuery = normalizeSubjectPattern(query ?? "");
    const listFilter = (parameter: string, value: string, allowed: readonly string[]) => {
      const selected = url.searchParams
        .get(parameter)
        ?.split(",")
        .filter((item) => allowed.includes(item));
      return !selected?.length || selected.includes(value);
    };
    const dateFilter = (parameter: string, value: string, comparison: "from" | "to") => {
      const raw = url.searchParams.get(parameter);
      if (!raw || Number.isNaN(new Date(raw).valueOf())) return true;
      return comparison === "from"
        ? value >= new Date(raw).toISOString()
        : value <= new Date(raw).toISOString();
    };
    // Attach each address's current alias status (display-only); the historical
    // alias_status stays untouched.
    const aliasStatuses = new Map(
      mockState.aliases.map((alias) => [alias.fullAddress.toLowerCase(), alias.status] as const),
    );
    const logs = mockState.logs
      .filter(
        (log) =>
          !query ||
          [log.rcptTo, log.mailFrom, log.headerFrom, log.subject].some((value) =>
            includes(value, query),
          ) ||
          (Boolean(subjectQuery) && subjectSearchText(log.subject ?? "").includes(subjectQuery)),
      )
      .filter((log) =>
        listFilter("result", log.result, [
          "forwarded",
          "catch_all_forwarded",
          "partial_failed",
          "failed",
          "rejected",
        ]),
      )
      .filter((log) =>
        listFilter("alias_status", log.aliasStatus, [
          "registered",
          "unregistered",
          "disabled",
          "deleted",
        ]),
      )
      .filter((log) => listFilter("route_type", log.routeType, ["alias", "catch_all", "reject"]))
      .filter((log) => dateFilter("from", log.receivedAt, "from"))
      .filter((log) => dateFilter("to", log.receivedAt, "to"))
      .map((log) => ({
        ...log,
        currentAliasStatus: aliasStatuses.get(log.rcptTo.toLowerCase()) ?? null,
      }));
    const page = logPaged(logs, url);
    return page ? ok(page) : fail(400, "INVALID_CURSOR", "cursor is invalid.");
  }),

  http.get(`${API}/failed-inbox`, ({ request }) => {
    const url = requestUrl(request);
    if (!url) return fail(400, "INVALID_URL", "Request URL is invalid.");
    const query = url.searchParams.get("q")?.trim().toLocaleLowerCase();
    const subjectQuery = normalizeSubjectPattern(query ?? "");
    const status = url.searchParams.get("status");
    const items = mockState.failedItems
      .filter(
        (item) => !status || !FAILED_STATUSES.includes(status as never) || item.status === status,
      )
      .filter(
        (item) =>
          !query ||
          [item.rcptTo, item.mailFrom, item.headerFrom, item.subject, item.errorSummary].some(
            (value) => includes(value, query),
          ) ||
          (Boolean(subjectQuery) && subjectSearchText(item.subject ?? "").includes(subjectQuery)),
      )
      .filter((item) => {
        const from = url.searchParams.get("from");
        return (
          !from ||
          Number.isNaN(new Date(from).valueOf()) ||
          item.receivedAt >= new Date(from).toISOString()
        );
      })
      .filter((item) => {
        const to = url.searchParams.get("to");
        return (
          !to ||
          Number.isNaN(new Date(to).valueOf()) ||
          item.receivedAt <= new Date(to).toISOString()
        );
      })
      .sort((left, right) => right.receivedAt.localeCompare(left.receivedAt));
    return ok(paged(items, url));
  }),

  http.get(`${API}/failed-inbox/:id/raw`, ({ params }) => {
    const item = failedById(String(params.id));
    if (!item) return fail(404, "FAILED_ITEM_NOT_FOUND", "Failed inbox item not found.");
    const raw = [
      `From: ${item.headerFrom ?? item.mailFrom ?? "unknown@example.com"}`,
      `To: ${item.rcptTo}`,
      `Subject: ${item.subject ?? ""}`,
      `Message-ID: ${item.messageId ?? ""}`,
      "Content-Type: text/plain; charset=utf-8",
      "",
      "This is a mocked failed-delivery message.",
    ].join("\r\n");
    return new HttpResponse(raw, {
      headers: {
        "Content-Type": "message/rfc822",
        "Content-Disposition": `attachment; filename="failed-mail-${item.id}.eml"`,
      },
    });
  }),

  http.get(`${API}/failed-inbox/:id/attachments/:index`, ({ params }) => {
    const item = failedById(String(params.id));
    if (!item) return fail(404, "FAILED_ITEM_NOT_FOUND", "Failed inbox item not found.");
    const index = Number(params.index);
    if (index !== 0) return fail(404, "ATTACHMENT_NOT_FOUND", "Attachment was not found.");
    return new HttpResponse(new TextEncoder().encode("mock attachment"), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="invoice.pdf"`,
      },
    });
  }),

  http.get(`${API}/failed-inbox/:id`, ({ params }) => {
    const item = failedById(String(params.id));
    if (!item) return fail(404, "FAILED_ITEM_NOT_FOUND", "Failed inbox item not found.");
    if (item.status === "unread") {
      item.status = "read";
      item.updatedAt = new Date().toISOString();
    }
    return ok({
      ...item,
      body: {
        text: `This mocked message to ${item.rcptTo} could not be delivered.\n\n${item.errorSummary ?? "Forwarding failed."}`,
        html: `<main><h1>${item.subject ?? "Failed delivery"}</h1><p>This mocked HTML message to <strong>${item.rcptTo}</strong> could not be delivered.</p><p><a href="https://example.com">Open the original service</a></p><img alt="Remote image" data-external-src="https://images.example.com/pixel.png" /></main>`,
        hasExternalImages: true,
        attachments: [
          {
            index: 0,
            filename: "invoice.pdf",
            mimeType: "application/pdf",
            size: 15,
            disposition: "attachment",
            related: false,
          },
        ],
        headers: [
          { key: "From", value: item.headerFrom ?? item.mailFrom ?? "Unknown" },
          { key: "To", value: item.rcptTo },
          { key: "Subject", value: item.subject ?? "" },
        ],
      },
    });
  }),

  http.patch(`${API}/failed-inbox/:id`, async ({ params, request }) => {
    const item = failedById(String(params.id));
    if (!item) return fail(404, "FAILED_ITEM_NOT_FOUND", "Failed inbox item not found.");
    const body = await bodyOf(request);
    if (
      !body ||
      typeof body.status !== "string" ||
      !FAILED_STATUSES.includes(body.status as never)
    ) {
      return fail(400, "INVALID_STATUS", "Invalid failed inbox status.");
    }
    item.status = body.status as (typeof FAILED_STATUSES)[number];
    item.updatedAt = new Date().toISOString();
    return ok({ updated: true });
  }),

  http.delete(`${API}/failed-inbox/:id`, ({ params }) => {
    const index = mockState.failedItems.findIndex((item) => item.id === String(params.id));
    if (index < 0) return fail(404, "FAILED_ITEM_NOT_FOUND", "Failed inbox item not found.");
    mockState.failedItems.splice(index, 1);
    return empty();
  }),
];
