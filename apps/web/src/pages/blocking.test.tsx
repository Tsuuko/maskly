import type { Alias, BlockingSettings } from "@maskly/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api.js";
import { BlockingPage } from "./blocking.js";

vi.mock("../api.js", () => ({ api: vi.fn() }));

function makeAlias(id: string, localPart: string): Alias {
  return {
    id,
    localPart,
    domain: "example.test",
    fullAddress: `${localPart}@example.test`,
    label: null,
    siteUrl: null,
    siteKey: null,
    note: null,
    blockedSubjectPatterns: [],
    status: "active",
    generationMode: "manual",
    randomLength: null,
    destinationIds: [],
    destinations: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
    lastReceivedAt: null,
    receiveCount: 0,
  };
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("saves an unregistered-recipient subject rule", async () => {
  let settings: BlockingSettings = {
    blockedSenderAddresses: [],
    blockedSenderDomains: [],
    blockedSubjectPatterns: [],
    allBlockedSubjectPatterns: [],
  };
  const alias = makeAlias("als_example", "mail");
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path.startsWith("/aliases?")) return { items: [alias], page: 1, totalPages: 1 };
    if (path === "/blocking" && init?.method === "PATCH" && typeof init.body === "string") {
      settings = JSON.parse(init.body) as BlockingSettings;
      return { updated: true } as never;
    }
    return settings;
  });

  render(<BlockingPage />);
  await screen.findByRole("tab", { name: /Unregistered/ });
  fireEvent.click(screen.getByRole("tab", { name: /Unregistered/ }));
  fireEvent.change(screen.getByLabelText("Pattern"), { target: { value: " Newsletter " } });
  fireEvent.click(screen.getByRole("button", { name: "Add block" }));
  await screen.findByText("newsletter");
  fireEvent.click(screen.getByRole("button", { name: "Save blocking settings" }));

  await waitFor(() => expect(settings.blockedSubjectPatterns).toEqual(["newsletter"]));
  await screen.findByText("Blocking settings saved.");
});

it("saves a subject rule for an alias after the first 100 results", async () => {
  const settings: BlockingSettings = {
    blockedSenderAddresses: [],
    blockedSenderDomains: [],
    blockedSubjectPatterns: [],
    allBlockedSubjectPatterns: [],
  };
  const firstPage = Array.from({ length: 100 }, (_, index) =>
    makeAlias(`als_${index + 1}`, `alias-${index + 1}`),
  );
  const laterAlias = makeAlias("als_101", "alias-101");
  let savedPatterns: string[] | null = null;
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path === "/blocking") return settings;
    if (path.startsWith("/aliases?")) {
      return new URL(path, "https://maskly.test").searchParams.get("page") === "2"
        ? { items: [laterAlias], page: 2, total: 101, totalPages: 2 }
        : { items: firstPage, page: 1, total: 101, totalPages: 2 };
    }
    if (
      path === `/aliases/${laterAlias.id}` &&
      init?.method === "PATCH" &&
      typeof init.body === "string"
    ) {
      savedPatterns = (JSON.parse(init.body) as { blockedSubjectPatterns: string[] })
        .blockedSubjectPatterns;
      return { ...laterAlias, blockedSubjectPatterns: savedPatterns };
    }
    return settings;
  });

  render(<BlockingPage />);
  await screen.findByRole("tab", { name: /Per alias/ });
  fireEvent.click(screen.getByRole("tab", { name: /Per alias/ }));
  await screen.findByRole("option", { name: new RegExp(firstPage[0]!.fullAddress) });
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  await screen.findByRole("option", { name: new RegExp(laterAlias.fullAddress) });
  fireEvent.click(screen.getByRole("option", { name: new RegExp(laterAlias.fullAddress) }));
  fireEvent.change(screen.getByLabelText("Pattern"), { target: { value: "Newsletter" } });
  fireEvent.click(screen.getByRole("button", { name: "Add block" }));
  await screen.findByText("newsletter");
  fireEvent.click(screen.getByRole("button", { name: "Save blocking settings" }));

  await waitFor(() => expect(savedPatterns).toEqual(["newsletter"]));
  await screen.findByText("Blocking settings saved.");
});

it("does not change pages while saving an alias rule", async () => {
  const settings: BlockingSettings = {
    blockedSenderAddresses: [],
    blockedSenderDomains: [],
    blockedSubjectPatterns: [],
    allBlockedSubjectPatterns: [],
  };
  const firstAlias = makeAlias("als_first", "first");
  const secondAlias = makeAlias("als_second", "second");
  let resolvePatch!: (alias: Alias) => void;
  const patch = new Promise<Alias>((resolve) => {
    resolvePatch = resolve;
  });
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path === "/blocking") return settings;
    if (path.startsWith("/aliases?")) {
      return new URL(path, "https://maskly.test").searchParams.get("page") === "2"
        ? { items: [secondAlias], page: 2, total: 101, totalPages: 2 }
        : { items: [firstAlias], page: 1, total: 101, totalPages: 2 };
    }
    if (path === `/aliases/${firstAlias.id}` && init?.method === "PATCH") return patch;
    return settings;
  });

  render(<BlockingPage />);
  await screen.findByRole("tab", { name: /Per alias/ });
  fireEvent.click(screen.getByRole("tab", { name: /Per alias/ }));
  await screen.findByRole("option", { name: new RegExp(firstAlias.fullAddress) });
  fireEvent.change(screen.getByLabelText("Pattern"), { target: { value: "Newsletter" } });
  fireEvent.click(screen.getByRole("button", { name: "Add block" }));
  await screen.findByText("newsletter");
  fireEvent.click(screen.getByRole("button", { name: "Save blocking settings" }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(`/aliases/${firstAlias.id}`, expect.anything()),
  );

  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  expect(vi.mocked(api).mock.calls.filter(([path]) => path.includes("page=2"))).toHaveLength(0);

  resolvePatch({ ...firstAlias, blockedSubjectPatterns: ["newsletter"] });
  await screen.findByText("Blocking settings saved.");
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  await screen.findByRole("option", { name: new RegExp(secondAlias.fullAddress) });
});
