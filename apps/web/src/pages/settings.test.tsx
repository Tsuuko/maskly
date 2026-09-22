import type { Settings } from "@maskly/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { api } from "../api.js";
import { SettingsPage } from "./settings.js";

vi.mock("../api.js", () => ({ api: vi.fn() }));
function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <SettingsPage />
    </QueryClientProvider>,
  );
}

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
  renderPage();
  const checkbox = await screen.findByRole("checkbox", { name: "gone@example.com (unavailable)" });
  expect((checkbox as HTMLInputElement).checked).toBe(true);
  fireEvent.click(checkbox);
  await waitFor(() =>
    expect(screen.queryByRole("checkbox", { name: "gone@example.com (unavailable)" })).toBeNull(),
  );
  fireEvent.change(screen.getByDisplayValue("gone@example.com (unavailable)"), {
    target: { value: "" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
  await waitFor(() => expect(settings.catchAllDestinationIds).toEqual([]));
  expect(settings.defaultDestinationId).toBeNull();
  await screen.findByText("Settings saved.");
});
