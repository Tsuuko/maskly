import { beforeEach, describe, expect, it, vi } from "vitest";
import { handle } from "../entrypoints/background";
import type { ExtensionSettings } from "../utils/settings";

const settings: ExtensionSettings = {
  apiEndpoint: "https://maskly.example",
  clientId: "client-id",
  clientSecret: "client-secret",
};

beforeEach(async () => {
  await browser.storage.local.clear();
  vi.unstubAllGlobals();
});

describe("handle", () => {
  it("returns stored settings", async () => {
    await browser.storage.local.set({ "maskly-settings": settings });
    await expect(handle({ type: "get-settings" })).resolves.toEqual(settings);
  });

  it("saves settings", async () => {
    await expect(handle({ type: "save-settings", settings })).resolves.toBe(true);
    await expect(handle({ type: "get-settings" })).resolves.toEqual(settings);
  });

  it("sends Access service-token headers and unwraps the envelope", async () => {
    await browser.storage.local.set({ "maskly-settings": settings });
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({ data: { siteKey: "example.com" }, error: null }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const site = await handle({ type: "site", url: "https://example.com/page" });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://maskly.example/extension/site?url=https%3A%2F%2Fexample.com%2Fpage",
      expect.objectContaining({ headers: expect.any(Headers) }),
    );
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init).toBeDefined();
    const headers = new Headers(init?.headers);
    expect(headers.get("CF-Access-Client-Id")).toBe("client-id");
    expect(headers.get("CF-Access-Client-Secret")).toBe("client-secret");
    expect(site).toEqual({ siteKey: "example.com" });
  });

  it("rejects requests before configuration is complete", async () => {
    await expect(handle({ type: "site", url: "https://example.com" })).rejects.toThrow(
      "Configure the API endpoint and Access service token first.",
    );
  });

  it("surfaces API errors from the envelope", async () => {
    await browser.storage.local.set({ "maskly-settings": settings });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        Response.json({ data: null, error: { message: "Alias already exists." } }, { status: 409 }),
      ),
    );
    await expect(
      handle({
        type: "create",
        url: "https://example.com",
        mode: "site_random",
        domain: "maskly.example",
      }),
    ).rejects.toThrow("Alias already exists.");
  });

  it("rejects unknown message types", async () => {
    await expect(
      handle({ type: "nonsense" } as unknown as Parameters<typeof handle>[0]),
    ).rejects.toThrow("Unknown extension request.");
  });
});
