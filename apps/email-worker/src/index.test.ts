import * as subjectUtils from "@maskly/shared/subject";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deliver } from "./delivery.js";
import { decodedHeader, senderFromHeader } from "./headers.js";
import worker, { rawForFailedDelivery } from "./index.js";
import { metadata } from "./persistence.js";
import { blockedSenderReason, decideRoute, parseRecipient } from "./routing.js";

const knownLengths = new WeakMap<ReadableStream<Uint8Array>, number>();

// Node stand-in for the Workers native length-aware stream; enforce both limits.
beforeEach(() => {
  vi.stubGlobal(
    "FixedLengthStream",
    class extends TransformStream<Uint8Array, Uint8Array> {
      constructor(size: number) {
        let received = 0;
        super({
          transform(chunk, controller) {
            received += chunk.byteLength;
            if (received > size) throw new Error("FixedLengthStream: too many bytes");
            controller.enqueue(chunk);
          },
          flush() {
            if (received !== size) throw new Error("FixedLengthStream: too few bytes");
          },
        });
        knownLengths.set(this.readable, size);
      }
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const destinations = [
  { id: "dst_main", email: "main@example.com" },
  { id: "dst_sub", email: "sub@example.com" },
];
describe("email routing", () => {
  it("normalizes recipients using the final at sign", () => {
    expect(parseRecipient(" Alias@Example.COM ")).toEqual({
      localPart: "alias",
      domain: "example.com",
    });
    expect(parseRecipient("invalid")).toBeNull();
  });
  it("does not route to an alias registered on a different domain", async () => {
    const db = {
      prepare(query: string) {
        return {
          bind(...args: unknown[]) {
            return {
              async first() {
                // decideRoute binds (domain, localPart, domain) — args[0] is
                // the accepted-domain EXISTS probe.
                if (query.includes("LEFT JOIN aliases")) {
                  const domain = String(args[0]);
                  return domain === "tsuuko.dev"
                    ? {
                        domain_accepted: 1,
                        id: "als_active",
                        local_part: "foo",
                        status: "active",
                        catch_all_destination_ids: "[]",
                        blocked_sender_addresses: "[]",
                        blocked_sender_domains: "[]",
                        blocked_subject_patterns: "[]",
                        alias_blocked_subject_patterns: "[]",
                      }
                    : {
                        domain_accepted: 1,
                        id: null,
                        local_part: null,
                        status: null,
                        catch_all_destination_ids: "[]",
                        blocked_sender_addresses: "[]",
                        blocked_sender_domains: "[]",
                        blocked_subject_patterns: "[]",
                        alias_blocked_subject_patterns: "[]",
                      };
                }
                return null;
              },
              async all() {
                return { results: destinations };
              },
            };
          },
        };
      },
    } as unknown as D1Database;

    await expect(decideRoute(db, "foo", "tsuuko.dev")).resolves.toMatchObject({
      aliasId: "als_active",
      routeType: "alias",
    });
    // Same local part on an unregistered domain falls through to catch-all.
    await expect(decideRoute(db, "foo", "other.dev")).resolves.toMatchObject({
      aliasId: null,
      routeType: "reject",
      rejectReason: "CATCH_ALL_NOT_CONFIGURED",
    });
  });
  it("rejects mail for a domain the app has not registered", async () => {
    const db = mockRoutingDb({
      alias: { id: "als_active", local_part: "foo", status: "active" },
      catchAllIds: ["dst_main"],
      domainAccepted: false,
    });

    await expect(decideRoute(db, "foo", "unknown.dev")).resolves.toMatchObject({
      aliasId: null,
      routeType: "reject",
      rejectReason: "DOMAIN_NOT_ACCEPTED",
    });
  });
  it("routes deleted aliases to catch-all destinations", async () => {
    const db = mockRoutingDb({
      alias: { id: "als_deleted", local_part: "old", status: "deleted" },
      catchAllIds: ["dst_main"],
    });

    await expect(decideRoute(db, "old", "example.com")).resolves.toMatchObject({
      aliasId: "als_deleted",
      aliasStatus: "deleted",
      routeType: "catch_all",
      destinations,
      rejectReason: null,
    });
  });
  it("uses unregistered subject filters before and after permanent alias deletion", async () => {
    for (const alias of [
      { id: "als_deleted", local_part: "old", status: "deleted" as const },
      { id: null, local_part: null, status: null },
    ]) {
      const db = mockRoutingDb({
        alias,
        catchAllIds: ["dst_main"],
        blockedSubjects: ["newsletter"],
        aliasSubjects: ["order"],
      });
      const logIdentity = {
        aliasId: alias.id,
        aliasStatus: alias.status ?? "unregistered",
      };
      await expect(
        decideRoute(db, "old", "example.com", [], () => "Weekly Newsletter"),
      ).resolves.toMatchObject({
        ...logIdentity,
        routeType: "reject",
        rejectReason: "SUBJECT_BLOCKED",
      });
      await expect(
        decideRoute(db, "old", "example.com", [], () => "Order confirmation"),
      ).resolves.toMatchObject({ ...logIdentity, routeType: "catch_all", destinations });
    }
  });
  it("continues rejecting disabled aliases", async () => {
    const db = mockRoutingDb({
      alias: { id: "als_disabled", local_part: "paused", status: "disabled" },
      catchAllIds: ["dst_main"],
    });

    await expect(decideRoute(db, "paused", "example.com")).resolves.toMatchObject({
      aliasId: "als_disabled",
      aliasStatus: "disabled",
      routeType: "reject",
      rejectReason: "ALIAS_DISABLED",
    });
  });
  it("blocks exact addresses and domain subdomains from either sender source", () => {
    const settings = {
      blockedSenderAddresses: ["blocked@example.com"],
      blockedSenderDomains: ["marketing.example.org"],
    };

    expect(blockedSenderReason(["Blocked@Example.COM", null], settings)).toBe(
      "SENDER_ADDRESS_BLOCKED",
    );
    expect(
      blockedSenderReason(["bounce@mailer.invalid", "news@eu.marketing.example.org"], settings),
    ).toBe("SENDER_DOMAIN_BLOCKED");
    expect(blockedSenderReason(["allowed@example.com"], settings)).toBeNull();
  });
  it("rejects a blocked sender before loading forwarding destinations", async () => {
    const db = mockRoutingDb({
      alias: { id: "als_active", local_part: "orders", status: "active" },
      catchAllIds: ["dst_main"],
      blockedAddresses: ["blocked@example.com"],
    });

    await expect(
      decideRoute(db, "orders", "example.com", ["BLOCKED@EXAMPLE.COM"]),
    ).resolves.toMatchObject({
      aliasId: "als_active",
      aliasStatus: "registered",
      routeType: "reject",
      rejectReason: "SENDER_ADDRESS_BLOCKED",
    });
  });
  it("blocks catch-all mail by subject patterns without decoding for aliases", async () => {
    let decoded = 0;
    const readSubject = () => {
      decoded++;
      return "IMPORTANT\u3000Notice";
    };
    const withAlias = mockRoutingDb({
      alias: { id: "als_active", local_part: "orders", status: "active" },
      catchAllIds: ["dst_main"],
      blockedSubjects: ["important notice"],
    });
    const catchAllOnly = mockRoutingDb({
      alias: { id: null, local_part: null, status: null },
      catchAllIds: ["dst_main"],
      blockedSubjects: ["important notice"],
    });

    await expect(
      decideRoute(withAlias, "orders", "example.com", [], readSubject),
    ).resolves.toMatchObject({
      aliasId: "als_active",
      aliasStatus: "registered",
      routeType: "alias",
    });
    expect(decoded).toBe(0);

    await expect(
      decideRoute(catchAllOnly, "unknown", "example.com", [], readSubject),
    ).resolves.toMatchObject({
      aliasId: null,
      aliasStatus: "unregistered",
      routeType: "reject",
      rejectReason: "SUBJECT_BLOCKED",
    });
    expect(decoded).toBe(1);
  });
  it.each(["all", "alias", "unregistered"])(
    "blocks invisible and bidi-disguised subjects for %s rules",
    async (scope) => {
      const db = mockRoutingDb({
        alias:
          scope === "unregistered"
            ? { id: null, local_part: null, status: null }
            : { id: "als_active", local_part: "orders", status: "active" },
        catchAllIds: ["dst_main"],
        ...(scope === "all"
          ? { allSubjects: ["apple"] }
          : scope === "alias"
            ? { aliasSubjects: ["apple"] }
            : { blockedSubjects: ["apple"] }),
      });
      for (const subject of [
        "【A\u200dpple】ご利用中",
        "【\u202epa\u202c\u2069\u2066\u202elp\u202c\u2069e】ご利用中",
        "【ＡＰＰＬＥ】ご利用中",
      ]) {
        await expect(
          decideRoute(db, "orders", "example.com", [], () => subject),
        ).resolves.toMatchObject({ routeType: "reject", rejectReason: "SUBJECT_BLOCKED" });
      }
      await expect(
        decideRoute(db, "orders", "example.com", [], () => "Order confirmation"),
      ).resolves.toMatchObject({ routeType: scope === "unregistered" ? "catch_all" : "alias" });
    },
  );
  it("does not turn invisible-only legacy rules into a match-all filter", async () => {
    const db = mockRoutingDb({
      alias: { id: "als_active", local_part: "orders", status: "active" },
      catchAllIds: [],
      aliasSubjects: ["\u200b", "\u202e\u202c"],
    });
    await expect(
      decideRoute(db, "orders", "example.com", [], () => "Order confirmation"),
    ).resolves.toMatchObject({ routeType: "alias" });
  });
  it("blocks a registered alias by its own subject patterns", async () => {
    let decoded = 0;
    const readSubject = () => {
      decoded++;
      return "Weekly Newsletter";
    };
    const db = mockRoutingDb({
      alias: { id: "als_active", local_part: "orders", status: "active" },
      catchAllIds: ["dst_main"],
      aliasSubjects: ["newsletter"],
    });

    await expect(decideRoute(db, "orders", "example.com", [], readSubject)).resolves.toMatchObject({
      aliasId: "als_active",
      aliasStatus: "registered",
      routeType: "reject",
      rejectReason: "SUBJECT_BLOCKED",
    });
    expect(decoded).toBe(1);
  });
  it("blocks a registered alias by an all-mail subject pattern", async () => {
    const db = mockRoutingDb({
      alias: { id: "als_active", local_part: "orders", status: "active" },
      catchAllIds: ["dst_main"],
      allSubjects: ["newsletter"],
    });
    await expect(
      decideRoute(db, "orders", "example.com", [], () => "Weekly Newsletter"),
    ).resolves.toMatchObject({
      aliasId: "als_active",
      aliasStatus: "registered",
      routeType: "reject",
      rejectReason: "SUBJECT_BLOCKED",
    });
  });
  it("does not decode the subject for a registered alias without patterns", async () => {
    let decoded = 0;
    const readSubject = () => {
      decoded++;
      return null;
    };
    const db = mockRoutingDb({
      alias: { id: "als_active", local_part: "orders", status: "active" },
      catchAllIds: ["dst_main"],
      blockedSubjects: ["newsletter"],
    });

    await expect(decideRoute(db, "orders", "example.com", [], readSubject)).resolves.toMatchObject({
      routeType: "alias",
    });
    expect(decoded).toBe(0);
  });
  it("passes through catch-all mail whose subject matches no pattern", async () => {
    const db = mockRoutingDb({
      alias: { id: null, local_part: null, status: null },
      catchAllIds: ["dst_main"],
      blockedSubjects: ["newsletter"],
    });

    await expect(
      decideRoute(db, "unknown", "example.com", [], () => "Order Confirmation"),
    ).resolves.toMatchObject({
      aliasId: null,
      aliasStatus: "unregistered",
      routeType: "catch_all",
      destinations,
    });
  });
  it("continues forwarding after one destination fails", async () => {
    const forward = vi.fn(async (email: string) => {
      if (email.startsWith("sub")) throw new Error("mailbox unavailable");
    });
    const result = await deliver({ canBeForwarded: true, forward }, destinations, "alias");
    expect(forward).toHaveBeenCalledTimes(2);
    expect(result.result).toBe("partial_failed");
    expect(result.failures).toHaveLength(1);
  });
  it("does not forward a non-forwardable message", async () => {
    const forward = vi.fn();
    const result = await deliver({ canBeForwarded: false, forward }, destinations, "alias");
    expect(forward).not.toHaveBeenCalled();
    expect(result.result).toBe("failed");
    expect(result.failures[0]?.errorCode).toBe("MESSAGE_NOT_FORWARDABLE");
  });
  it("marks a successful catch-all delivery", async () => {
    const result = await deliver(
      { canBeForwarded: true, forward: vi.fn(async () => undefined) },
      destinations,
      "catch_all",
    );
    expect(result.result).toBe("catch_all_forwarded");
  });
  it("does not read the raw stream after successful delivery", async () => {
    const message = {
      rawSize: 0,
      get raw(): ReadableStream<Uint8Array> {
        throw new Error("raw should not be read");
      },
    };
    await expect(rawForFailedDelivery(message, { failures: [] })).resolves.toBeNull();
  });
  it("reads the raw stream only when delivery failed", async () => {
    const raw = new TextEncoder().encode("raw MIME");
    const message = { rawSize: raw.byteLength, raw: new Blob([raw]).stream() };
    const value = await rawForFailedDelivery(message, {
      failures: [
        {
          destinationId: "dst_main",
          email: "main@example.com",
          errorCode: "FORWARD_FAILED",
          errorMessage: "mailbox unavailable",
        },
      ],
    });
    expect(value).toBe(message.raw);
    expect(message.raw.locked).toBe(false);
    expect(await new Response(value).text()).toBe("raw MIME");
  });
  it("continues logging when failed delivery raw cannot be read", async () => {
    const error = new Error("already consumed");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const message = {
      rawSize: 1024,
      get raw(): ReadableStream<Uint8Array> {
        throw error;
      },
    };

    await expect(
      rawForFailedDelivery(message, {
        failures: [
          {
            destinationId: "dst_main",
            email: "main@example.com",
            errorCode: "FORWARD_FAILED",
            errorMessage: "mailbox unavailable",
          },
        ],
      }),
    ).resolves.toBeNull();
    expect(consoleError).toHaveBeenCalledWith(
      JSON.stringify({
        message: "Failed to read raw MIME after delivery failure",
        error: error.message,
      }),
    );
    consoleError.mockRestore();
  });
  it("extracts decoded metadata without parsing the MIME body", () => {
    const headers = new Headers({
      from: "=?UTF-8?B?44Ki44Oe44K+44Oz?= <store@amazon.co.jp>",
      "message-id": "<amazon-message@example.com>",
      subject: "=?UTF-8?B?44GU5rOo5paH44Gu44GK55+l44KJ44Gb?=",
    });
    const value = metadata({
      from: "bounce@amazon.co.jp",
      headers,
      rawSize: 8 * 1024 * 1024,
      to: "Alias@Example.COM",
    });

    expect(value).toMatchObject({
      rcptTo: "alias@example.com",
      mailFrom: "bounce@amazon.co.jp",
      headerFrom: "store@amazon.co.jp",
      subject: "ご注文のお知らせ",
      messageId: "<amazon-message@example.com>",
      rawSize: 8 * 1024 * 1024,
    });
  });
  it("handles missing optional message headers", () => {
    expect(
      metadata({
        from: "",
        headers: new Headers(),
        rawSize: 0,
        to: "alias@example.com",
      }),
    ).toMatchObject({
      mailFrom: null,
      headerFrom: null,
      subject: null,
      messageId: null,
    });
  });
  it("decodes adjacent quoted-printable header words", () => {
    expect(
      decodedHeader("=?UTF-8?Q?Amazon=E3=81=8B=E3=82=89?= =?UTF-8?Q?=E3=81=AE=E9=80=9A=E7=9F=A5?="),
    ).toBe("Amazonからの通知");
    expect(senderFromHeader('"Amazon Store" <store@amazon.co.jp>')).toBe("store@amazon.co.jp");
  });
  it("decodes multibyte characters split across adjacent encoded words", () => {
    expect(decodedHeader("=?UTF-8?B?QeOB?= =?UTF-8?B?gg==?=")).toBe("Aあ");
    expect(decodedHeader("=?UTF-8?Q?A=E3=81?= =?UTF-8?Q?=82?=")).toBe("Aあ");
    expect(decodedHeader("=?UTF-8*ja?B?44GC?=")).toBe("あ");
  });
  it("preserves cleaning and length limits for unencoded headers", () => {
    expect(decodedHeader(null)).toBeNull();
    expect(decodedHeader(" \t ")).toBeNull();
    expect(decodedHeader("  Plain subject 日本語  ")).toBe("Plain subject 日本語");
    expect(decodedHeader("x".repeat(3000))).toBe("x".repeat(2048));
    expect(decodedHeader("=?UTF-8?B?44GC?=")).toBe("あ");
  });
  it("preserves whitespace outside valid encoded words", () => {
    expect(decodedHeader("Question?= =?Answer")).toBe("Question?= =?Answer");
  });
  it("does not interpret display names or comments as mailbox syntax", () => {
    const encoded = "=?UTF-8?B?PGFsbG93ZWRAZXhhbXBsZS5jb20+?=";
    for (const value of [
      `${encoded} <blocked@example.com>`,
      "=?UTF-8?Q?<allowed@example.com>?= <blocked@example.com>",
      '"<allowed@example.com>" <blocked@example.com>',
      '"allowed@example.com" blocked@example.com',
      '"escaped \\" <allowed@example.com>" <blocked@example.com>',
      "Display (nested (allowed@example.com) <other@example.com>) <blocked@example.com>",
    ]) {
      const sender = senderFromHeader(value);
      expect(sender).toBe("blocked@example.com");
      expect(
        blockedSenderReason(["bounce@example.net", sender], {
          blockedSenderAddresses: ["blocked@example.com"],
          blockedSenderDomains: [],
        }),
      ).toBe("SENDER_ADDRESS_BLOCKED");
    }
  });
  it("preserves encoded-word-like text inside mailbox local parts", () => {
    for (const address of [
      "user+tag=?x?Q?foo?=@example.com",
      "=?x?Q?foo?=@example.com",
      '"has =?x?Q?foo?= inside"@example.com',
    ]) {
      for (const value of [address, `User <${address}>`, `=?UTF-8?Q?User?= <${address}>`]) {
        expect(senderFromHeader(value)).toBe(address);
      }
    }
  });
  it("extracts quoted and commented sender addresses", () => {
    expect(senderFromHeader('Example (store@example.invalid) <"foo bar"@example.com>')).toBe(
      '"foo bar"@example.com',
    );
    expect(senderFromHeader("foo(comment@example.invalid)@example.com")).toBe("foo@example.com");
  });
  it("extracts extended international sender addresses", () => {
    expect(senderFromHeader('User <""@example.com>')).toBe('""@example.com');
    expect(senderFromHeader("利用者 <ユーザー@例え.テスト>")).toBe("ユーザー@例え.テスト");
    expect(senderFromHeader("Literal <foo@[bar(baz)]>")).toBe("foo@[bar(baz)]");
    expect(decodedHeader("=?iso-8859-8-e?Q?=E0?=")).toBe("א");
  });
});

function mockRoutingDb(options: {
  alias: {
    id: string | null;
    local_part: string | null;
    status: "active" | "disabled" | "deleted" | null;
  };
  catchAllIds: string[];
  blockedAddresses?: string[];
  blockedDomains?: string[];
  blockedSubjects?: string[];
  allSubjects?: string[];
  aliasSubjects?: string[];
  domainAccepted?: boolean;
}) {
  return {
    prepare(query: string) {
      const statement = {
        bind: () => statement,
        async first() {
          if (query.includes("LEFT JOIN aliases")) {
            return {
              domain_accepted: options.domainAccepted === false ? 0 : 1,
              ...options.alias,
              catch_all_destination_ids: JSON.stringify(options.catchAllIds),
              blocked_sender_addresses: JSON.stringify(options.blockedAddresses ?? []),
              blocked_sender_domains: JSON.stringify(options.blockedDomains ?? []),
              blocked_subject_patterns: JSON.stringify(options.blockedSubjects ?? []),
              all_blocked_subject_patterns: JSON.stringify(options.allSubjects ?? []),
              alias_blocked_subject_patterns: JSON.stringify(options.aliasSubjects ?? []),
            };
          }
          return options.alias;
        },
        async all() {
          return { results: destinations };
        },
      };
      return statement;
    },
  } as unknown as D1Database;
}

describe("email() pipeline", () => {
  type ContextOptions = {
    alias?: { id: string; localPart: string; status: "active" | "disabled" | "deleted" } | null;
    domainAccepted?: boolean;
    catchAllIds?: string[];
    blockedAddresses?: string[];
    blockedSubjects?: string[];
    allSubjects?: string[];
    aliasSubjects?: string[];
    aliasDestinations?: Array<{ id: string; email: string }>;
    batchFailure?: Error;
  };
  const queries: Array<{ sql: string; bindings: unknown[] }> = [];

  function stubDb(options: ContextOptions) {
    queries.length = 0;
    const statement = (sql: string, bindings: unknown[] = []) => ({
      bind: (...args: unknown[]) => statement(sql, args),
      async first() {
        queries.push({ sql, bindings });
        if (sql.includes("FROM settings s LEFT JOIN aliases")) {
          const alias = options.alias;
          return {
            domain_accepted: options.domainAccepted === false ? 0 : 1,
            id: alias?.id ?? null,
            local_part: alias?.localPart ?? null,
            status: alias?.status ?? null,
            catch_all_destination_ids: JSON.stringify(options.catchAllIds ?? []),
            blocked_sender_addresses: JSON.stringify(options.blockedAddresses ?? []),
            blocked_sender_domains: "[]",
            blocked_subject_patterns: JSON.stringify(options.blockedSubjects ?? []),
            all_blocked_subject_patterns: JSON.stringify(options.allSubjects ?? []),
            alias_blocked_subject_patterns: JSON.stringify(options.aliasSubjects ?? []),
          };
        }
        return null;
      },
      async all() {
        queries.push({ sql, bindings });
        if (sql.includes("ad.alias_id = ?") || sql.includes("id IN (")) {
          return {
            results: options.aliasDestinations ?? [
              { id: "dst_main", email: "main@example.com" },
              { id: "dst_sub", email: "sub@example.com" },
            ],
          };
        }
        return { results: [] };
      },
      async run() {
        queries.push({ sql, bindings });
        return { meta: { changes: 1 } };
      },
    });
    const db = {
      prepare: (sql: string) => statement(sql),
      batch: async (statements: Array<ReturnType<typeof statement>>) => {
        if (options.batchFailure) throw options.batchFailure;
        for (const s of statements) await s.run();
        return [];
      },
    } as unknown as D1Database;
    return db;
  }

  type FakeMessage = ForwardableEmailMessage & {
    setReject: ReturnType<typeof vi.fn>;
    forward: ReturnType<typeof vi.fn>;
  };

  function fakeMessage(over: Record<string, unknown> = {}): FakeMessage {
    return {
      to: "orders@example.com",
      from: "bounce@shop.example",
      headers: new Headers({ from: "Shop <bounce@shop.example>", subject: "Order shipped" }),
      rawSize: 8,
      raw: new Blob([new TextEncoder().encode("raw MIME")]).stream(),
      canBeForwarded: true,
      setReject: vi.fn(),
      forward: vi.fn(async () => undefined),
      ...over,
    } as unknown as FakeMessage;
  }

  const receiveLogInserts = () =>
    queries.filter(({ sql }) => sql.startsWith("INSERT INTO receive_logs"));

  it("rejects an unparseable recipient and logs INVALID_RECIPIENT", async () => {
    const message = fakeMessage({ to: "invalid" });
    await worker.email(message, { DB: stubDb({}), FAILED_MAILS: r2Stub() });
    expect(message.setReject).toHaveBeenCalledWith("Address not available");
    const inserts = receiveLogInserts();
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.bindings).toMatchObject([
      expect.any(String),
      expect.any(String),
      null,
      "invalid",
      "unregistered",
      "reject",
      "rejected",
      "bounce@shop.example",
      null,
      null,
      null,
      null,
      "[]",
      "INVALID_RECIPIENT",
      null,
    ]);
    expect(queries.some(({ sql }) => sql.startsWith("INSERT INTO failed_inbox_items"))).toBe(false);
  });

  it("rejects unregistered domains with saveRejection", async () => {
    const message = fakeMessage();
    await worker.email(message, { DB: stubDb({ domainAccepted: false }), FAILED_MAILS: r2Stub() });
    expect(message.setReject).toHaveBeenCalledWith("Address not available");
    expect(receiveLogInserts()[0]?.bindings.at(-2)).toBe("DOMAIN_NOT_ACCEPTED");
    expect(message.forward).not.toHaveBeenCalled();
  });

  it("rejects a blocked sender with saveSenderRejection including metadata", async () => {
    const message = fakeMessage();
    await worker.email(message, {
      DB: stubDb({
        alias: { id: "als_orders", localPart: "orders", status: "active" },
        blockedAddresses: ["bounce@shop.example"],
      }),
      FAILED_MAILS: r2Stub(),
    });
    expect(message.setReject).toHaveBeenCalledWith("Sender not allowed");
    const insert = receiveLogInserts()[0];
    expect(insert?.sql).toContain("message_id");
    expect(insert?.bindings).toContain("Order shipped");
    expect(insert?.bindings).toContain("SENDER_ADDRESS_BLOCKED");
    expect(message.forward).not.toHaveBeenCalled();
  });

  it("blocks an encoded-word-like mailbox when the envelope sender differs", async () => {
    const address = "user+tag=?x?Q?foo?=@example.com";
    const message = fakeMessage({ headers: new Headers({ from: `User <${address}>` }) });
    const put = vi.fn(async () => undefined);
    await worker.email(message, {
      DB: stubDb({
        alias: { id: "als_orders", localPart: "orders", status: "active" },
        blockedAddresses: [address],
      }),
      FAILED_MAILS: r2Stub(put),
    });
    expect(message.setReject).toHaveBeenCalledWith("Sender not allowed");
    expect(receiveLogInserts()[0]?.bindings).toContain("SENDER_ADDRESS_BLOCKED");
    expect(message.forward).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it("blocks an obfuscated encoded subject without forwarding and keeps its original log text", async () => {
    const subject =
      "【A\u200dpple】ご利用\u200c中のア\u200dカウン\u200bト情報をご\u2060確認ください";
    const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(subject)));
    const message = fakeMessage({ headers: new Headers({ subject: `=?UTF-8?B?${encoded}?=` }) });
    await worker.email(message, {
      DB: stubDb({
        alias: { id: "als_orders", localPart: "orders", status: "active" },
        aliasSubjects: ["apple"],
      }),
      FAILED_MAILS: r2Stub(),
    });
    expect(message.forward).not.toHaveBeenCalled();
    expect(message.setReject).toHaveBeenCalled();
    const insert = receiveLogInserts()[0];
    expect(insert?.bindings[9]).toBe(subject);
    expect(insert?.bindings[13]).toBe("SUBJECT_BLOCKED");
    expect(insert?.bindings[14]).toContain("apple");
  });

  it("rejects catch-all mail by blocked subject with saveSenderRejection", async () => {
    const message = fakeMessage({
      headers: new Headers({ from: "n@shop.example", subject: "Weekly Newsletter" }),
    });
    await worker.email(message, {
      DB: stubDb({ alias: null, catchAllIds: ["dst_main"], blockedSubjects: ["newsletter"] }),
      FAILED_MAILS: r2Stub(),
    });
    expect(message.setReject).toHaveBeenCalledWith("Address not available");
    expect(receiveLogInserts()[0]?.bindings).toContain("SUBJECT_BLOCKED");
  });

  it("rejects a disabled alias via saveRejection", async () => {
    const message = fakeMessage();
    await worker.email(message, {
      DB: stubDb({
        alias: { id: "als_paused", localPart: "orders", status: "disabled" },
        catchAllIds: ["dst_main"],
      }),
      FAILED_MAILS: r2Stub(),
    });
    expect(message.setReject).toHaveBeenCalledWith("Address not available");
    const insert = receiveLogInserts()[0];
    expect(insert?.bindings.slice(8, 13)).toEqual([null, null, null, null, "[]"]);
    expect(insert?.bindings).toContain("ALIAS_DISABLED");
  });

  it.each(["alias", "catch-all", "rejected", "failed", "no rules", "empty search", "no subject"])(
    "computes subject search at most once for %s mail across filters and persistence",
    async (mode) => {
      const subject =
        mode === "no subject" ? null : mode === "empty search" ? "\u200b" : "【\u202eelppa\u202c】";
      const expected = subject === null ? null : subjectUtils.subjectSearchText(subject);
      const search = vi.spyOn(subjectUtils, "subjectSearchText");
      const headers = new Headers();
      if (subject !== null)
        headers.set(
          "subject",
          `=?UTF-8?B?${btoa(String.fromCharCode(...new TextEncoder().encode(subject)))}?=`,
        );
      const message = fakeMessage({ headers });
      if (mode === "failed") message.forward.mockRejectedValue(new Error("forward failed"));
      await worker.email(message, {
        DB: stubDb({
          alias:
            mode === "catch-all"
              ? null
              : { id: "als_orders", localPart: "orders", status: "active" },
          catchAllIds: ["dst_main"],
          allSubjects: mode === "no rules" ? [] : ["unmatched all rule"],
          aliasSubjects:
            mode === "no rules" ? [] : mode === "rejected" ? ["apple"] : ["unmatched alias rule"],
          blockedSubjects: ["unmatched catch-all rule"],
        }),
        FAILED_MAILS: r2Stub(),
      });
      expect(search).toHaveBeenCalledTimes(subject === null ? 0 : 1);
      const log = receiveLogInserts()[0];
      expect(log?.bindings[9]).toBe(subject);
      expect(log?.bindings[14]).toBe(expected);
      if (mode === "rejected") {
        expect(message.forward).not.toHaveBeenCalled();
        expect(log?.bindings[13]).toBe("SUBJECT_BLOCKED");
      } else {
        expect(message.forward).toHaveBeenCalledTimes(2);
        expect(message.setReject).not.toHaveBeenCalled();
      }
      if (mode === "failed") {
        const failed = queries.find(({ sql }) => sql.startsWith("INSERT INTO failed_inbox_items"));
        expect(failed?.bindings[9]).toBe(subject);
        expect(failed?.bindings[15]).toBe(expected);
      }
    },
  );

  it("keeps subject search caches separate for concurrent messages, even with the same subject", async () => {
    const search = vi.spyOn(subjectUtils, "subjectSearchText");
    const env = {
      DB: stubDb({
        alias: { id: "als_orders", localPart: "orders", status: "active" },
        allSubjects: ["unmatched all rule"],
        aliasSubjects: ["unmatched alias rule"],
      }),
      FAILED_MAILS: r2Stub(),
    };
    await Promise.all(
      ["First subject", "First subject", "Other subject"].map((subject) =>
        worker.email(fakeMessage({ headers: new Headers({ subject }) }), env),
      ),
    );
    expect(search).toHaveBeenCalledTimes(3);
    expect(
      receiveLogInserts()
        .map(({ bindings }) => bindings[14])
        .sort((a, b) => String(a).localeCompare(String(b))),
    ).toEqual(["first subject", "first subject", "other subject"]);
  });

  it("forwards to every verified destination and logs without touching R2", async () => {
    const put = vi.fn(async () => undefined);
    const message = fakeMessage();
    await worker.email(message, {
      DB: stubDb({ alias: { id: "als_orders", localPart: "orders", status: "active" } }),
      FAILED_MAILS: r2Stub(put),
    });
    expect(message.forward).toHaveBeenCalledTimes(2);
    expect(message.forward).toHaveBeenNthCalledWith(1, "main@example.com");
    expect(message.forward).toHaveBeenNthCalledWith(2, "sub@example.com");
    expect(put).not.toHaveBeenCalled();
    expect(receiveLogInserts()[0]?.bindings).toContain("forwarded");
    expect(queries.some(({ sql }) => sql.startsWith("UPDATE aliases SET receive_count"))).toBe(
      true,
    );
    expect(queries.some(({ sql }) => sql.startsWith("INSERT INTO failed_inbox_items"))).toBe(false);
  });

  it("persists raw mail and a failed-inbox row after a partial delivery failure", async () => {
    const put = vi.fn(async (_key: string, _body: ReadableStream<Uint8Array>) => undefined);
    const message = fakeMessage({
      forward: vi.fn(async (email: string) => {
        if (email === "sub@example.com") throw new Error("mailbox unavailable");
      }),
    });
    await worker.email(message, {
      DB: stubDb({ alias: { id: "als_orders", localPart: "orders", status: "active" } }),
      FAILED_MAILS: r2Stub(put),
    });
    expect(put).toHaveBeenCalledTimes(1);
    expect(String(put.mock.calls[0]?.[0])).toMatch(
      /^failed-mails\/\d{4}\/\d{2}\/\d{2}\/fin_.+\.eml$/,
    );
    const failedInsert = queries.find(({ sql }) =>
      sql.startsWith("INSERT INTO failed_inbox_items"),
    );
    expect(String(failedInsert?.bindings[0])).toMatch(/^fin_/);
    expect(String(failedInsert?.bindings.at(-2))).toMatch(/\.eml$/);
    expect(failedInsert?.bindings).toContain("FORWARD_FAILED");
    expect(receiveLogInserts()[0]?.bindings).toContain("partial_failed");
  });

  it("reports NO_AVAILABLE_DESTINATION when the alias has no verified destinations", async () => {
    const put = vi.fn(async (_key: string, _body: ReadableStream<Uint8Array>) => undefined);
    const message = fakeMessage();
    await worker.email(message, {
      DB: stubDb({
        alias: { id: "als_orders", localPart: "orders", status: "active" },
        aliasDestinations: [],
      }),
      FAILED_MAILS: r2Stub(put),
    });
    expect(message.forward).not.toHaveBeenCalled();
    expect(receiveLogInserts()[0]?.bindings).toContain("failed");
    expect(receiveLogInserts()[0]?.bindings).toContain("NO_AVAILABLE_DESTINATION");
    expect(queries.some(({ sql }) => sql.startsWith("INSERT INTO failed_inbox_items"))).toBe(true);
  });

  it.each(["none", "all", "partial"])("propagates R2 failure after %s delivery", async (mode) => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const put = vi.fn(async () => {
      throw new Error("R2 unavailable");
    });
    const message = fakeMessage({
      forward: vi.fn(async (email: string) => {
        if (mode !== "partial" || email === "sub@example.com") throw new Error("forward failed");
      }),
    });
    await expect(
      worker.email(message, {
        DB: stubDb({
          alias: { id: "als_orders", localPart: "orders", status: "active" },
          aliasDestinations: mode === "none" ? [] : destinations,
        }),
        FAILED_MAILS: r2Stub(put),
      }),
    ).rejects.toThrow("FAILED_INBOX_SAVE_FAILED");
    expect(put).toHaveBeenCalledTimes(1);
    expect(message.forward).toHaveBeenCalledTimes(mode === "none" ? 0 : 2);
    expect(receiveLogInserts()[0]?.bindings).toContain(
      `${mode === "none" ? "NO_AVAILABLE_DESTINATION" : "FORWARD_FAILED"},FAILED_INBOX_SAVE_FAILED`,
    );
    consoleError.mockRestore();
  });

  it("does not accept failed delivery when R2 returns no stored object", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const message = fakeMessage({
      forward: vi.fn(async () => {
        throw new Error("forward failed");
      }),
    });
    await expect(
      worker.email(message, {
        DB: stubDb({ alias: { id: "als_orders", localPart: "orders", status: "active" } }),
        FAILED_MAILS: r2Stub(vi.fn(async () => null)),
      }),
    ).rejects.toThrow("FAILED_INBOX_SAVE_FAILED");
    consoleError.mockRestore();
  });

  it.each(["getter", "stream"])(
    "propagates raw %s failure instead of accepting lost mail",
    async (mode) => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const message = fakeMessage({
        forward: vi.fn(async () => {
          throw new Error("forward failed");
        }),
      });
      Object.defineProperty(message, "raw", {
        get() {
          if (mode === "getter") throw new Error("raw unavailable");
          return new ReadableStream({
            start(controller) {
              controller.error(new Error("read failed"));
            },
          });
        },
      });
      const put = vi.fn();
      await expect(
        worker.email(message, {
          DB: stubDb({ alias: { id: "als_orders", localPart: "orders", status: "active" } }),
          FAILED_MAILS: r2Stub(put),
        }),
      ).rejects.toThrow("FAILED_INBOX_SAVE_FAILED");
      expect(receiveLogInserts()[0]?.bindings).toContain("FORWARD_FAILED,FAILED_INBOX_SAVE_FAILED");
      expect(put).toHaveBeenCalledTimes(mode === "getter" ? 0 : 1);
      expect(message.forward).toHaveBeenCalledTimes(2);
      consoleError.mockRestore();
    },
  );

  it.each(["all", "partial"])(
    "preserves %s failed mail with recovery metadata when D1 fails",
    async (mode) => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const message = fakeMessage({
        forward: vi.fn(async (email: string) => {
          if (mode === "all" || email === "sub@example.com") throw new Error("forward failed");
        }),
      });
      const db = stubDb({
        alias: { id: "als_orders", localPart: "orders", status: "active" },
        batchFailure: new Error("D1 unavailable"),
      });
      const batch = vi.spyOn(db, "batch");
      const put = vi.fn(
        async (_key: string, _body: ReadableStream<Uint8Array> | string) => undefined,
      );
      const outcome = worker.email(message, { DB: db, FAILED_MAILS: r2Stub(put) });
      if (mode === "all") await expect(outcome).rejects.toThrow("D1 unavailable");
      else await expect(outcome).resolves.toBeUndefined();
      expect(batch).toHaveBeenCalledTimes(1);
      expect(put).toHaveBeenCalledTimes(2);
      const [bodyKey] = put.mock.calls[0]!;
      const [recoveryKey, recoveryBody] = put.mock.calls[1]!;
      expect(recoveryKey).toBe(`${bodyKey}.recovery.json`);
      if (typeof recoveryBody !== "string") throw new Error("Recovery metadata must be JSON text");
      expect(JSON.parse(recoveryBody)).toMatchObject({
        version: 1,
        logId: expect.stringMatching(/^log_/),
        failedId: expect.stringMatching(/^fin_/),
        r2Key: bodyKey,
        route: { aliasId: "als_orders", aliasStatus: "registered" },
        message: { rcptTo: "orders@example.com", subject: "Order shipped" },
        delivery: { result: mode === "all" ? "failed" : "partial_failed" },
      });
      expect(message.forward).toHaveBeenCalledTimes(2);
      consoleError.mockRestore();
    },
  );

  it("propagates a recovery failure and retains the only stored MIME", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const message = fakeMessage({
      forward: vi.fn(async () => {
        throw new Error("forward failed");
      }),
    });
    const put = vi
      .fn()
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error("recovery unavailable"));
    const remove = vi.fn();
    await expect(
      worker.email(message, {
        DB: stubDb({
          alias: { id: "als_orders", localPart: "orders", status: "active" },
          batchFailure: new Error("D1 unavailable"),
        }),
        FAILED_MAILS: { ...r2Stub(put), delete: remove } as unknown as R2Bucket,
      }),
    ).rejects.toThrow("recovery unavailable");
    expect(put).toHaveBeenCalledTimes(2);
    expect(remove).not.toHaveBeenCalled();
    expect(message.forward).toHaveBeenCalledTimes(2);
    consoleError.mockRestore();
  });

  it("does not replay successful deliveries after a D1 logging failure", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const message = fakeMessage();
    Object.defineProperty(message, "raw", {
      get() {
        throw new Error("must not read raw");
      },
    });
    const put = vi.fn();
    await worker.email(message, {
      DB: stubDb({
        alias: { id: "als_orders", localPart: "orders", status: "active" },
        batchFailure: new Error("D1 unavailable"),
      }),
      FAILED_MAILS: r2Stub(put),
    });
    expect(message.forward).toHaveBeenCalledTimes(2);
    expect(put).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it.each([
    20 * 1024 * 1024 - 1,
    20 * 1024 * 1024,
    20 * 1024 * 1024 + 1,
    25 * 1024 * 1024 - 1,
    25 * 1024 * 1024,
  ])("streams failed MIME of %i bytes to R2 without an ArrayBuffer", async (size) => {
    const arrayBuffer = vi.spyOn(Response.prototype, "arrayBuffer").mockImplementation(() => {
      throw new Error("MIME must not be buffered");
    });
    let remaining = size;
    const chunk = new Uint8Array(64 * 1024);
    const raw = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!remaining) {
          controller.close();
          return;
        }
        const length = Math.min(remaining, chunk.length);
        controller.enqueue(chunk.subarray(0, length));
        remaining -= length;
      },
    });
    const message = fakeMessage({
      rawSize: size,
      forward: vi.fn(async () => {
        throw new Error("forward failed");
      }),
    });
    let rawAccesses = 0;
    Object.defineProperty(message, "raw", {
      get() {
        rawAccesses++;
        // Forward attempts must finish before the single-use stream is exposed.
        expect(message.forward.mock.settledResults.map((result) => result.type)).toEqual([
          "rejected",
          "rejected",
        ]);
        return raw;
      },
    });
    const put = vi.fn(async (_key: string, body: ReadableStream<Uint8Array>) => {
      expect(knownLengths.get(body)).toBe(size);
    });
    await worker.email(message, {
      DB: stubDb({ alias: { id: "als_orders", localPart: "orders", status: "active" } }),
      FAILED_MAILS: r2Stub(put),
    });
    expect(rawAccesses).toBe(1);
    expect(remaining).toBe(0);
    expect(raw.locked).toBe(false);
    expect(put).toHaveBeenCalledTimes(1);
    expect(message.forward).toHaveBeenCalledTimes(2);
    expect(arrayBuffer).not.toHaveBeenCalled();
    expect(queries.some(({ sql }) => sql.startsWith("INSERT INTO failed_inbox_items"))).toBe(true);
  });

  it.each([25 * 1024 * 1024 + 1, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.5])(
    "propagates invalid failed MIME size %s without reading raw",
    async (size) => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const message = fakeMessage({
        rawSize: size,
        forward: vi.fn(async () => {
          throw new Error("forward failed");
        }),
      });
      const readRaw = vi.fn(() => {
        throw new Error("must not read raw");
      });
      Object.defineProperty(message, "raw", { get: readRaw });
      const put = vi.fn();
      await expect(
        worker.email(message, {
          DB: stubDb({ alias: { id: "als_orders", localPart: "orders", status: "active" } }),
          FAILED_MAILS: r2Stub(put),
        }),
      ).rejects.toThrow("FAILED_INBOX_SAVE_FAILED");
      expect(readRaw).not.toHaveBeenCalled();
      expect(put).not.toHaveBeenCalled();
      expect(receiveLogInserts()[0]?.bindings).toContain("FORWARD_FAILED,FAILED_INBOX_SAVE_FAILED");
    },
  );

  it.each([7, 9])(
    "propagates rawSize mismatch %i instead of saving truncated mail",
    async (size) => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const message = fakeMessage({
        rawSize: size,
        forward: vi.fn(async () => {
          throw new Error("forward failed");
        }),
      });
      await expect(
        worker.email(message, {
          DB: stubDb({ alias: { id: "als_orders", localPart: "orders", status: "active" } }),
          FAILED_MAILS: r2Stub(),
        }),
      ).rejects.toThrow("FAILED_INBOX_SAVE_FAILED");
      expect(queries.some(({ sql }) => sql.startsWith("INSERT INTO failed_inbox_items"))).toBe(
        false,
      );
      expect(message.raw.locked).toBe(false);
    },
  );

  it("does not consume a locked single-use raw stream", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const message = fakeMessage({
      forward: vi.fn(async () => {
        throw new Error("forward failed");
      }),
    });
    const reader = message.raw.getReader();
    const put = vi.fn();
    try {
      await expect(
        worker.email(message, {
          DB: stubDb({ alias: { id: "als_orders", localPart: "orders", status: "active" } }),
          FAILED_MAILS: r2Stub(put),
        }),
      ).rejects.toThrow("FAILED_INBOX_SAVE_FAILED");
      expect(put).not.toHaveBeenCalled();
    } finally {
      reader.releaseLock();
    }
  });

  it("cancels the producer after an early R2 failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const cancel = vi.fn();
    const raw = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(1024));
      },
      cancel,
    });
    const message = fakeMessage({
      raw,
      rawSize: 1024 * 1024,
      forward: vi.fn(async () => {
        throw new Error("forward failed");
      }),
    });
    const put = vi.fn(async () => {
      throw new Error("R2 unavailable");
    });
    await expect(
      worker.email(message, {
        DB: stubDb({ alias: { id: "als_orders", localPart: "orders", status: "active" } }),
        FAILED_MAILS: r2Stub(put),
      }),
    ).rejects.toThrow("FAILED_INBOX_SAVE_FAILED");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(raw.locked).toBe(false);
    expect(put).toHaveBeenCalledTimes(1);
  });

  it("rethrows D1 lookup failures so Cloudflare retries the message", async () => {
    queries.length = 0;
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const db = {
      prepare(sql: string) {
        return {
          bind: () => ({
            async first() {
              if (sql.includes("FROM settings s LEFT JOIN aliases"))
                throw new Error("D1_ERROR: unavailable");
              return null;
            },
            async all() {
              return { results: [] };
            },
          }),
        };
      },
    } as unknown as D1Database;
    const message = fakeMessage();
    await expect(worker.email(message, { DB: db, FAILED_MAILS: r2Stub() })).rejects.toThrow(
      "D1_ERROR: unavailable",
    );
    expect(message.setReject).not.toHaveBeenCalled();
    expect(receiveLogInserts()).toHaveLength(0);
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});

function r2Stub(put: ReturnType<typeof vi.fn> = vi.fn()) {
  return {
    async put(key: string, body: ReadableStream<Uint8Array> | string, options: R2PutOptions) {
      const result = await put(key, body, options);
      if (result === null) return null;
      if (body instanceof ReadableStream) {
        expect(knownLengths.has(body)).toBe(true);
        const reader = body.getReader();
        try {
          while (!(await reader.read()).done) {
            /* drain without buffering */
          }
        } finally {
          reader.releaseLock();
        }
      }
      return result;
    },
  } as unknown as R2Bucket;
}
