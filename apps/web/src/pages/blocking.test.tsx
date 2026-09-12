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

it("shows an alias load error after blocking settings load", async () => {
  const settings: BlockingSettings = {
    blockedSenderAddresses: [],
    blockedSenderDomains: [],
    blockedSubjectPatterns: [],
    allBlockedSubjectPatterns: [],
  };
  let rejectAliases!: (error: Error) => void;
  const aliases = new Promise<never>((_, reject) => {
    rejectAliases = reject;
  });
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === "/blocking") return settings;
    if (path.startsWith("/aliases?")) return aliases;
    throw new Error(`Unexpected request: ${path}`);
  });

  render(<BlockingPage />);
  await screen.findByRole("heading", { name: "Blocking" });
  rejectAliases(new Error("Could not load aliases."));

  await screen.findByText("Could not load aliases.");
});

it("shows only active aliases ordered by rule count", async () => {
  const settings: BlockingSettings = {
    blockedSenderAddresses: [],
    blockedSenderDomains: [],
    blockedSubjectPatterns: [],
    allBlockedSubjectPatterns: [],
  };
  const mostRules = {
    ...makeAlias("als_many", "many"),
    blockedSubjectPatterns: ["one", "two"],
  };
  const disabled = {
    ...makeAlias("als_disabled", "disabled"),
    status: "disabled" as const,
    blockedSubjectPatterns: ["one", "two", "three"],
  };
  const fewRules = {
    ...makeAlias("als_few", "few"),
    blockedSubjectPatterns: ["one"],
  };
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === "/blocking") return settings;
    if (path.startsWith("/aliases?")) {
      return { items: [fewRules, disabled, mostRules], page: 1, totalPages: 1 };
    }
    throw new Error(`Unexpected request: ${path}`);
  });

  render(<BlockingPage />);
  fireEvent.click(await screen.findByRole("tab", { name: /Per alias/ }));

  const options = await screen.findAllByRole("option");
  expect(options.map((option) => option.textContent)).toEqual([
    expect.stringContaining(mostRules.fullAddress),
    expect.stringContaining(fewRules.fullAddress),
  ]);
});

it("shows an alias load error after changing pages", async () => {
  const settings: BlockingSettings = {
    blockedSenderAddresses: [],
    blockedSenderDomains: [],
    blockedSubjectPatterns: [],
    allBlockedSubjectPatterns: [],
  };
  const firstAlias = makeAlias("als_first", "first");
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === "/blocking") return settings;
    if (path.startsWith("/aliases?")) {
      if (new URL(path, "https://maskly.test").searchParams.get("page") === "2") {
        throw new Error("Could not load aliases page 2.");
      }
      return { items: [firstAlias], page: 1, totalPages: 2 };
    }
    throw new Error(`Unexpected request: ${path}`);
  });

  render(<BlockingPage />);
  await screen.findByRole("tab", { name: /Per alias/ });
  fireEvent.click(screen.getByRole("tab", { name: /Per alias/ }));
  await screen.findByRole("option", { name: new RegExp(firstAlias.fullAddress) });
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));

  await screen.findByText("Could not load aliases page 2.");
});

it("keeps global drafts when refresh fails and succeeds on retry", async () => {
  let settings: BlockingSettings = {
    blockedSenderAddresses: [],
    blockedSenderDomains: [],
    blockedSubjectPatterns: [],
    allBlockedSubjectPatterns: [],
  };
  const alias = makeAlias("als_example", "mail");
  let blockingGets = 0;
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path.startsWith("/aliases?")) return { items: [alias], page: 1, totalPages: 1 };
    if (path === "/blocking" && init?.method === "PATCH" && typeof init.body === "string") {
      settings = JSON.parse(init.body) as BlockingSettings;
      return { updated: true } as never;
    }
    if (path === "/blocking") {
      blockingGets += 1;
      if (blockingGets === 2) throw new Error("Could not refresh blocking settings.");
      return settings;
    }
    throw new Error(`Unexpected request: ${path}`);
  });

  render(<BlockingPage />);
  await screen.findByRole("tab", { name: /All mail/ });
  fireEvent.change(screen.getByLabelText("Pattern"), { target: { value: "Newsletter" } });
  fireEvent.click(screen.getByRole("button", { name: "Add block" }));
  await screen.findByText("newsletter");
  fireEvent.click(screen.getByRole("button", { name: "Save blocking settings" }));

  await screen.findByText("Blocking settings were saved, but could not be refreshed.");
  expect(screen.queryByText("Blocking settings saved.")).toBeNull();
  expect(screen.getByText("newsletter")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Save blocking settings" }));
  await screen.findByText("Blocking settings saved.");
  expect(
    screen.queryByText("Blocking settings were saved, but could not be refreshed."),
  ).toBeNull();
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
