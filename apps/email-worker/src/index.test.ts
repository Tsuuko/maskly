import { describe, expect, it, vi } from "vitest";
import { deliver } from "./delivery.js";
import { decodedHeader, senderFromHeader } from "./headers.js";
import { rawForFailedDelivery } from "./index.js";
import { metadata } from "./persistence.js";
import { parseRecipient } from "./routing.js";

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
      "Failed to read raw MIME after delivery failure",
      error,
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
