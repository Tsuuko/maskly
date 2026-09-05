import type { Alias, BlockingSettings } from "@maskly/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api.js";
import { BlockingPage } from "./blocking.js";

vi.mock("../api.js", () => ({ api: vi.fn() }));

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
  const alias: Alias = {
    id: "als_example",
    localPart: "mail",
    domain: "example.test",
    fullAddress: "mail@example.test",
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
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path.startsWith("/aliases?")) return { items: [alias], totalPages: 1 };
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
