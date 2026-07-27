import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { handlers } from "./handlers.js";
import { mockState, resetMockState } from "./state.js";

const server = setupServer(...handlers);
const request = (path: string, init?: RequestInit) => fetch(`http://localhost${path}`, init);

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => {
  server.resetHandlers();
  resetMockState();
});
afterAll(() => server.close());

describe("Web API mocks", () => {
  it("returns settings and persists updates", async () => {
    const initial = await request("/api/settings");
    expect((await initial.json()).data.emailDomain).toBe("alias.maskly.test");

    const update = await request("/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultRandomLength: 16 }),
    });
    expect(update.ok).toBe(true);
    expect(mockState.settings.defaultRandomLength).toBe(16);
    expect(mockState.settings.catchAllDestinationIds).toEqual(["dst_main"]);
  });

  it("filters aliases and creates a manual alias", async () => {
    const filtered = await request("/api/aliases?status=active&q=github");
    const page = (await filtered.json()).data;
    expect(page.items).toHaveLength(1);
    expect(page.items[0].id).toBe("als_github");

    const created = await request("/api/aliases", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        generationMode: "manual",
        localPart: "project-updates",
        destinationIds: ["dst_main"],
      }),
    });
    expect(created.status).toBe(201);
    expect((await created.json()).data.fullAddress).toBe("project-updates@alias.maskly.test");
  });

  it("requires soft deletion before permanent alias deletion", async () => {
    const rejected = await request("/api/aliases/als_github/permanent", { method: "DELETE" });
    expect(rejected.status).toBe(409);

    expect((await request("/api/aliases/als_github", { method: "DELETE" })).status).toBe(204);
    expect((await request("/api/aliases/als_github/permanent", { method: "DELETE" })).status).toBe(
      204,
    );
    expect(mockState.aliases.some((alias) => alias.id === "als_github")).toBe(false);
  });

  it("marks a failed inbox item as read when opening details", async () => {
    const response = await request("/api/failed-inbox/fin_github");
    const detail = (await response.json()).data;
    expect(detail.status).toBe("read");
    expect(detail.body.text).toContain("could not be delivered");
    expect(mockState.failedItems.find((item) => item.id === "fin_github")?.status).toBe("read");
  });
});
