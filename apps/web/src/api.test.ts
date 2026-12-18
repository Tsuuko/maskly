import { afterEach, expect, it, vi } from "vitest";
import { api, download } from "./api.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("prefixes API paths, preserves caller headers and unwraps falsy data", async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ data: false, error: null }));
  vi.stubGlobal("fetch", fetcher);
  const headers = new Headers({ "X-Test": "request" });
  expect(await api("/settings", { method: "PATCH", body: "{}", headers })).toBe(false);
  expect(fetcher).toHaveBeenCalledWith("/api/settings", {
    method: "PATCH",
    body: "{}",
    headers: expect.any(Headers),
  });
  const sent = fetcher.mock.calls[0]![1] as RequestInit;
  expect(Object.fromEntries(new Headers(sent.headers))).toEqual({
    "x-test": "request",
    "content-type": "application/json",
  });
  expect(headers.has("Content-Type")).toBe(false);
});

it("accepts an empty 204 response without parsing JSON", async () => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
  await expect(api("/aliases/one", { method: "DELETE" })).resolves.toBeUndefined();
});

it.each([
  [400, { data: null, error: { message: "Invalid input" } }, "Invalid input"],
  [200, { data: {}, error: { message: "Rejected" } }, "Rejected"],
  [500, { data: {}, error: null }, "Request failed."],
  [200, { data: null, error: null }, "Request failed."],
] as const)("rejects invalid API responses (%i, %j)", async (status, payload, message) => {
  vi.stubGlobal("fetch", async () => Response.json(payload, { status }));
  await expect(api("/settings")).rejects.toThrow(message);
});

it("propagates JSON parsing errors from non-JSON gateway responses", async () => {
  vi.stubGlobal("fetch", async () => new Response("<html>Bad gateway</html>", { status: 502 }));
  await expect(api("/settings")).rejects.toBeInstanceOf(SyntaxError);
});

it.each([
  ['attachment; filename="mail.eml"', "mail.eml"],
  [
    "attachment; filename=\"___.pdf\"; filename*=UTF-8''%E8%AB%8B%E6%B1%82%E6%9B%B8.pdf",
    "請求書.pdf",
  ],
  ["attachment; filename=\"fallback.pdf\"; filename*=UTF-8''%E0%A4%A", "fallback.pdf"],
  ["attachment", "download"],
])("downloads %s and releases the object URL after the click", async (disposition, filename) => {
  vi.useFakeTimers();
  const revokeObjectURL = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL = vi.fn(() => "blob:example");
      static override revokeObjectURL = revokeObjectURL;
    },
  );
  vi.stubGlobal(
    "fetch",
    async () => new Response("body", { headers: { "Content-Disposition": disposition } }),
  );
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await download("/api/failed-inbox/mail/raw");
  expect(click.mock.contexts).toMatchObject([{ download: filename, href: "blob:example" }]);
  expect(revokeObjectURL).not.toHaveBeenCalled();
  vi.runOnlyPendingTimers();
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:example");
});

it.each([
  [{ message: "Missing mail" }, "Missing mail"],
  [null, "Download failed."],
] as const)("reports failed downloads (%j)", async (error, message) => {
  vi.stubGlobal("fetch", async () => Response.json({ data: null, error }, { status: 404 }));
  await expect(download("/api/failed-inbox/mail/raw")).rejects.toThrow(message);
});
