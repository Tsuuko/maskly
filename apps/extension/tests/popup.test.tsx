// @vitest-environment jsdom
import type { Alias } from "@maskly/shared";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionMessage, ExtensionSite } from "../entrypoints/background.js";
import { App } from "../entrypoints/popup/main.js";

const alias: Alias = {
  id: "alias-1",
  localPart: "original",
  domain: "old.example",
  fullAddress: "original@old.example",
  label: null,
  siteUrl: "https://example.com",
  siteKey: "example.com",
  note: null,
  blockedSubjectPatterns: [],
  status: "active",
  generationMode: "manual",
  randomLength: null,
  destinationIds: [],
  destinations: [],
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  deletedAt: null,
  lastReceivedAt: null,
  receiveCount: 0,
};
const site: ExtensionSite = {
  siteKey: "example.com",
  siteLabel: "Old site",
  aliases: [alias],
  defaults: { default_site_random_length: 4, default_random_length: 8 },
  defaultIncrementalPrefix: false,
  nextNumber: 2,
  domains: ["old.example"],
};
const settings = {
  apiEndpoint: "https://old.example/api",
  clientId: "test-id",
  clientSecret: "test-secret",
};
const loadSite = vi.fn<() => Promise<ExtensionSite>>();
const sendMessage = vi.fn<(message: ExtensionMessage) => Promise<unknown>>();
const requestPermission = vi.fn<() => Promise<boolean>>();
const writeText = vi.fn<() => Promise<void>>();

beforeEach(async () => {
  loadSite.mockReset().mockResolvedValue(site);
  sendMessage.mockReset().mockImplementation(async (message) => {
    if (message.type === "site") return loadSite();
    if (message.type === "save-settings") return true;
    if (message.type === "create") return alias;
    throw new Error(`Unexpected message: ${message.type}`);
  });
  requestPermission.mockReset().mockResolvedValue(true);
  writeText.mockReset().mockResolvedValue(undefined);
  await browser.storage.local.clear();
  await browser.storage.local.set({ "maskly-settings": settings });
  vi.spyOn(browser.tabs, "query").mockImplementation(async () => [
    { url: "https://example.com/page" },
  ]);
  vi.spyOn(browser.runtime, "getManifest").mockReturnValue({
    manifest_version: 3,
    name: "maskly",
    version: "1.0.0",
  });
  vi.spyOn(browser.runtime, "sendMessage").mockImplementation((...args: unknown[]) =>
    sendMessage(args[0] as ExtensionMessage),
  );
  vi.spyOn(browser.permissions, "request").mockImplementation(requestPermission);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function openSettings() {
  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  await waitFor(() => {
    expect((screen.getByLabelText("API endpoint") as HTMLInputElement).value).toBe(
      settings.apiEndpoint,
    );
  });
}

async function saveConnection() {
  await openSettings();
  fireEvent.change(screen.getByLabelText("API endpoint"), {
    target: { value: "https://new.example/api" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
}

describe("settings refresh", () => {
  it("recovers after saving the initial configuration and clears the load error", async () => {
    loadSite.mockRejectedValueOnce(new Error("Configure the API endpoint first."));
    render(<App />);
    await screen.findByText("Configure the API endpoint first.");
    expect((screen.getByRole("button", { name: "Site alias" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await saveConnection();
    await screen.findByText("Old site");
    expect(screen.queryByText("Configure the API endpoint first.")).toBeNull();
    expect((screen.getByRole("button", { name: "Site alias" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    expect(loadSite).toHaveBeenCalledTimes(2);
  });

  it("drops old aliases and drafts while switching, then uses the new domain and defaults", async () => {
    const pending = Promise.withResolvers<ExtensionSite>();
    loadSite.mockResolvedValueOnce(site).mockReturnValueOnce(pending.promise);
    render(<App />);
    await screen.findByText("Old site");
    fireEvent.click(screen.getByRole("button", { name: "Edit alias" }));
    await saveConnection();
    await waitFor(() => expect(loadSite).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("Old site")).toBeNull();
    expect(screen.queryByText(alias.fullAddress)).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit alias" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    const create = screen.getByRole("button", { name: "Site alias" }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.click(create);
    expect(sendMessage.mock.calls.some(([message]) => message.type === "create")).toBe(false);
    await act(async () =>
      pending.resolve({
        ...site,
        siteLabel: "New site",
        aliases: [],
        domains: ["new.example"],
        defaultIncrementalPrefix: true,
        defaults: { default_site_random_length: 6, default_random_length: 12 },
      }),
    );
    expect((screen.getByLabelText("Domain") as HTMLSelectElement).value).toBe("new.example");
    expect((screen.getByLabelText("Next number") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Site alias" }));
    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        type: "create",
        url: "https://example.com/page",
        mode: "site_random",
        domain: "new.example",
        incrementalPrefix: true,
        length: 6,
      }),
    );
  });

  it("does not reload or save when cancelled", async () => {
    render(<App />);
    await screen.findByText("Old site");
    await openSettings();
    fireEvent.change(screen.getByLabelText("API endpoint"), {
      target: { value: "https://new.example/api" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Old site")).toBeDefined();
    expect(loadSite).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it.each([
    ["permission denied", "Host permission is required for this API endpoint."],
    ["save rejected", "Save failed"],
  ] as const)("shows an error and does not reload after %s", async (failure, expectedError) => {
    render(<App />);
    await screen.findByText("Old site");
    if (failure === "permission denied") requestPermission.mockResolvedValueOnce(false);
    else sendMessage.mockRejectedValueOnce(new Error("Save failed"));
    await saveConnection();
    await screen.findByText(expectedError);
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", { name: "Connection" })).toBeDefined();
    expect(loadSite).toHaveBeenCalledTimes(1);
  });

  it("shows an error for an invalid API endpoint without requesting host permissions", async () => {
    render(<App />);
    await screen.findByText("Old site");
    await openSettings();
    fireEvent.change(screen.getByLabelText("API endpoint"), {
      target: { value: "maskly.example.com/api" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText(
      "Enter a valid HTTPS API endpoint URL (http is only allowed for localhost).",
    );
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("allows plain HTTP only for localhost endpoints", async () => {
    render(<App />);
    await screen.findByText("Old site");
    await openSettings();
    fireEvent.change(screen.getByLabelText("API endpoint"), {
      target: { value: "http://maskly.example.com/api" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText(
      "Enter a valid HTTPS API endpoint URL (http is only allowed for localhost).",
    );
    expect(requestPermission).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("API endpoint"), {
      target: { value: "http://localhost:8787/api" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(requestPermission).toHaveBeenCalledWith({ origins: ["http://localhost:8787/*"] }),
    );
  });

  it.each(["success", "error"])("ignores stale initial load %s after a save", async (result) => {
    const pending = Promise.withResolvers<ExtensionSite>();
    loadSite
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ ...site, siteLabel: "New site" });
    render(<App />);
    await waitFor(() => expect(loadSite).toHaveBeenCalledTimes(1));
    await saveConnection();
    await screen.findByText("New site");
    await act(async () => {
      if (result === "success") pending.resolve(site);
      else pending.reject(new Error("Old connection failed"));
    });
    expect(screen.getByText("New site")).toBeDefined();
    expect(screen.queryByText("Old site")).toBeNull();
    expect(screen.queryByText("Old connection failed")).toBeNull();
  });

  it("shows a new load error instead of old data after changing connections", async () => {
    loadSite.mockResolvedValueOnce(site).mockRejectedValueOnce(new Error("New connection failed"));
    render(<App />);
    await screen.findByText("Old site");
    await saveConnection();
    await screen.findByText("New connection failed");
    expect(screen.queryByText("Old site")).toBeNull();
    expect((screen.getByRole("button", { name: "Site alias" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("does not allow connection changes during an alias mutation", async () => {
    const pending = Promise.withResolvers<Alias>();
    render(<App />);
    await screen.findByText("Old site");
    sendMessage.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: "Site alias" }));
    expect((screen.getByRole("button", { name: "Settings" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.queryByRole("heading", { name: "Connection" })).toBeNull();
    await act(async () => pending.resolve({ ...alias, id: "created-alias" }));
    expect((screen.getByRole("button", { name: "Settings" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
});

describe("alias address uniqueness", () => {
  it.each([
    { domain: "new.example", duplicate: false },
    { domain: "old.example", duplicate: true },
  ])("checks localPart together with domain ($domain)", async ({ domain, duplicate }) => {
    const other = {
      ...alias,
      id: "alias-2",
      localPart: "shared",
      domain,
      fullAddress: `shared@${domain}`,
    };
    loadSite.mockResolvedValueOnce({ ...site, aliases: [alias, other] });
    render(<App />);
    await screen.findByText("Old site");
    fireEvent.click(screen.getAllByRole("button", { name: "Edit alias" })[0]!);
    fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: " SHARED " } });
    if (!duplicate) {
      sendMessage.mockResolvedValueOnce({
        ...alias,
        localPart: "shared",
        fullAddress: `shared@${alias.domain}`,
      });
    }
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    if (duplicate) {
      expect(screen.getByText("That address is already in use.")).toBeDefined();
      expect(sendMessage).toHaveBeenCalledTimes(1);
    } else {
      await screen.findByRole("button", { name: `shared@${alias.domain}` });
      expect(screen.queryByText("That address is already in use.")).toBeNull();
      expect(sendMessage).toHaveBeenCalledWith({
        type: "edit",
        id: alias.id,
        localPart: "shared",
        label: null,
        note: null,
      });
    }
  });

  it("disables editor controls and prevents concurrent saves while updating an alias", async () => {
    const pending = Promise.withResolvers<Alias>();
    render(<App />);
    await screen.findByText("Old site");
    fireEvent.click(screen.getByRole("button", { name: "Edit alias" }));
    fireEvent.change(screen.getByLabelText(/^Address/), { target: { value: "updated" } });
    sendMessage.mockReturnValueOnce(pending.promise);
    const saveButton = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    const cancelButton = screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement;
    const addressInput = screen.getByLabelText(/^Address/) as HTMLInputElement;
    fireEvent.click(saveButton);
    expect(saveButton.disabled).toBe(true);
    expect(cancelButton.disabled).toBe(true);
    expect(addressInput.disabled).toBe(true);
    fireEvent.click(saveButton);
    expect(sendMessage.mock.calls.filter(([message]) => message.type === "edit")).toHaveLength(1);
    await act(async () =>
      pending.resolve({ ...alias, localPart: "updated", fullAddress: `updated@${alias.domain}` }),
    );
    await screen.findByRole("button", { name: `updated@${alias.domain}` });
  });
});

describe("alias creation and clipboard", () => {
  const created: Alias = {
    ...alias,
    id: "created-alias",
    localPart: "created",
    fullAddress: "created@old.example",
  };

  it.each(["Site alias", "Random alias"])(
    "keeps the created alias when copying fails (%s)",
    async (button) => {
      render(<App />);
      await screen.findByText("Old site");
      sendMessage.mockResolvedValueOnce(created);
      writeText.mockRejectedValueOnce(new Error("Clipboard access denied"));
      fireEvent.click(screen.getByRole("button", { name: button }));
      await screen.findByText(
        "Alias created, but could not copy the address. Copy it from the list.",
      );
      expect(screen.getByRole("button", { name: created.fullAddress })).toBeDefined();
      expect(screen.queryByText("Clipboard access denied")).toBeNull();
      expect(screen.queryByText("Could not create an alias.")).toBeNull();
      expect(sendMessage.mock.calls.filter(([message]) => message.type === "create")).toHaveLength(
        1,
      );
      expect(writeText).toHaveBeenCalledWith(created.fullAddress);
      expect((screen.getByRole("button", { name: button }) as HTMLButtonElement).disabled).toBe(
        false,
      );
    },
  );

  it("shows the creation failure without adding an alias or attempting a copy", async () => {
    render(<App />);
    await screen.findByText("Old site");
    sendMessage.mockRejectedValueOnce(new Error("Creation request failed"));
    fireEvent.click(screen.getByRole("button", { name: "Site alias" }));
    await screen.findByText("Creation request failed");
    expect(screen.queryByRole("button", { name: created.fullAddress })).toBeNull();
    expect(screen.getByRole("button", { name: alias.fullAddress })).toBeDefined();
    expect(screen.queryByText(/Alias created, but/)).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Site alias" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("reflects the creation before the clipboard promise settles", async () => {
    const pending = Promise.withResolvers<void>();
    render(<App />);
    await screen.findByText("Old site");
    sendMessage.mockResolvedValueOnce(created);
    writeText.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: "Site alias" }));
    await screen.findByRole("button", { name: created.fullAddress });
    expect((screen.getByRole("button", { name: "Site alias" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await act(async () => pending.resolve());
    expect(screen.queryByText(/Alias created, but/)).toBeNull();
  });

  it("increments the displayed next number after creating a numbered site alias", async () => {
    render(<App />);
    await screen.findByText("Old site");
    expect(screen.getByText("#2")).toBeDefined();
    fireEvent.click(screen.getByLabelText("Next number"));
    sendMessage.mockResolvedValueOnce(created);
    fireEvent.click(screen.getByRole("button", { name: "Random alias" }));
    await screen.findByRole("button", { name: created.fullAddress });
    expect(screen.getByText("#2")).toBeDefined();
    sendMessage.mockResolvedValueOnce({
      ...created,
      id: "created-2",
      fullAddress: "s2@old.example",
    });
    fireEvent.click(screen.getByRole("button", { name: "Site alias" }));
    await screen.findByRole("button", { name: "s2@old.example" });
    expect(screen.getByText("#3")).toBeDefined();
  });

  it("strips a trailing /api/ slash and guards empty endpoints when opening maskly", async () => {
    const createTab = vi.spyOn(browser.tabs, "create").mockResolvedValue({} as never);
    render(<App />);
    await screen.findByText("Old site");
    sendMessage.mockResolvedValueOnce({ ...settings, apiEndpoint: "https://old.example/api/" });
    fireEvent.click(screen.getByRole("button", { name: "Open maskly" }));
    await waitFor(() => expect(createTab).toHaveBeenCalledWith({ url: "https://old.example" }));
    sendMessage.mockResolvedValueOnce({ ...settings, apiEndpoint: "" });
    fireEvent.click(screen.getByRole("button", { name: "Open maskly" }));
    await screen.findByText("Configure the API endpoint first.");
    expect(createTab).toHaveBeenCalledTimes(1);
  });
});

it("shows a copy failure when copying an existing alias fails", async () => {
  render(<App />);
  await screen.findByText("Old site");
  writeText.mockRejectedValueOnce(new Error("Clipboard access denied"));
  fireEvent.click(screen.getByRole("button", { name: "Copy alias" }));
  await screen.findByText("Could not copy the address.");
  expect(screen.queryByText("Clipboard access denied")).toBeNull();
});
