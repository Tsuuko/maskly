import type { Settings } from "@maskly/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api.js";
import { SettingsPage } from "./settings.js";

vi.mock("../api.js", () => ({ api: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("lets users remove unavailable forwarding defaults before saving", async () => {
  let settings: Settings = {
    domains: [],
    emailWorkerMetricsUrl: "",
    defaultDestinationId: "gone",
    catchAllDestinationIds: ["gone"],
    defaultGenerationMode: "random",
    defaultSiteRandomLength: 6,
    defaultRandomLength: 12,
    defaultIncrementalPrefix: false,
    blockedSenderAddresses: [],
    blockedSenderDomains: [],
    blockedSubjectPatterns: [],
    allBlockedSubjectPatterns: [],
    lastDestinationSyncAt: null,
    destinations: [{ id: "gone", email: "gone@example.com", status: "unavailable" }],
  };
  vi.mocked(api).mockImplementation(async (_path, init) => {
    if (init?.method === "PATCH" && typeof init.body === "string")
      settings = JSON.parse(init.body) as Settings;
    return settings;
  });
  render(<SettingsPage />);
  const checkbox = await screen.findByRole("checkbox", { name: "gone@example.com (unavailable)" });
  expect((checkbox as HTMLInputElement).checked).toBe(true);
  fireEvent.click(checkbox);
  expect(screen.queryByRole("checkbox", { name: "gone@example.com (unavailable)" })).toBeNull();
  fireEvent.change(screen.getByDisplayValue("gone@example.com (unavailable)"), {
    target: { value: "" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  await waitFor(() => expect(settings.catchAllDestinationIds).toEqual([]));
  expect(settings.defaultDestinationId).toBeNull();
  await screen.findByText("Settings saved.");
});
