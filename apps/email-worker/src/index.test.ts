import { describe, expect, it, vi } from "vitest";
import { deliver } from "./delivery.js";
import { decodedHeader, senderFromHeader } from "./headers.js";
import { rawForFailedDelivery } from "./index.js";
import { metadata } from "./persistence.js";
import { blockedSenderReason, decideRoute, isAcceptedDomain, parseRecipient } from "./routing.js";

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
  it("treats a recipient domain as accepted only when registered", async () => {
    const present = {
      prepare: () => ({
        bind: () => ({
          async first() {
            return { "1": 1 };
          },
        }),
      }),
    } as unknown as D1Database;
    const absent = {
      prepare: () => ({
        bind: () => ({
          async first() {
            return null;
          },
        }),
      }),
    } as unknown as D1Database;
    await expect(isAcceptedDomain(present, "tsuuko.dev")).resolves.toBe(true);
    await expect(isAcceptedDomain(absent, "other.dev")).resolves.toBe(false);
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
      get raw(): ReadableStream<Uint8Array> {
        throw new Error("raw should not be read");
      },
    };
    await expect(rawForFailedDelivery(message, { failures: [] })).resolves.toBeNull();
  });
  it("reads the raw stream only when delivery failed", async () => {
    const raw = new TextEncoder().encode("raw MIME");
    const message = { raw: new Blob([raw]).stream() };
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
    expect(value ? new TextDecoder().decode(value) : null).toBe("raw MIME");
  });
  it("continues logging when failed delivery raw cannot be read", async () => {
    const error = new Error("already consumed");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const message = {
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
  it("preserves whitespace outside valid encoded words", () => {
    expect(decodedHeader("Question?= =?Answer")).toBe("Question?= =?Answer");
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
