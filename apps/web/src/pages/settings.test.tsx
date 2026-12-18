import type { BlockingSettings, Settings } from "@maskly/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api.js";
import { BlockingPage } from "./blocking.js";
import { SettingsPage } from "./settings.js";

vi.mock("../api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api.js")>()),
  api: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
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
      settings = { ...settings, ...JSON.parse(init.body) };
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

it("does not overwrite blocking rules when saving cached settings after navigation", async () => {
  let settings: Settings = {
    domains: [],
    emailWorkerMetricsUrl: "",
    defaultDestinationId: null,
    catchAllDestinationIds: [],
    defaultGenerationMode: "random",
    defaultSiteRandomLength: 6,
    defaultRandomLength: 12,
    defaultIncrementalPrefix: false,
    blockedSenderAddresses: [],
    blockedSenderDomains: [],
    blockedSubjectPatterns: [],
    allBlockedSubjectPatterns: [],
    lastDestinationSyncAt: null,
    destinations: [],
  };
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path.startsWith("/aliases?")) return { items: [], page: 1, totalPages: 1 };
    if (init?.method === "PATCH") {
      settings = { ...settings, ...(JSON.parse(init.body as string) as Partial<Settings>) };
    }
    if (path === "/settings") return { ...settings };
    return {
      blockedSenderAddresses: settings.blockedSenderAddresses,
      blockedSenderDomains: settings.blockedSenderDomains,
      blockedSubjectPatterns: settings.blockedSubjectPatterns,
      allBlockedSubjectPatterns: settings.allBlockedSubjectPatterns,
    } satisfies BlockingSettings;
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <SettingsPage />
    </QueryClientProvider>,
  );
  await screen.findByRole("button", { name: "Save settings" });
  view.rerender(
    <QueryClientProvider client={client}>
      <BlockingPage />
    </QueryClientProvider>,
  );
  fireEvent.change(await screen.findByLabelText("Rule type"), {
    target: { value: "sender-address" },
  });
  fireEvent.change(screen.getByLabelText("Pattern"), { target: { value: "blocked@example.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Add block" }));
  await screen.findByText("Blocking settings saved.");
  view.rerender(
    <QueryClientProvider client={client}>
      <SettingsPage />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Save settings" }));
  await screen.findByText("Settings saved.");
  const saveCall = vi
    .mocked(api)
    .mock.calls.find(([path, init]) => path === "/settings" && init?.method === "PATCH");
  expect(JSON.parse(saveCall![1]!.body as string)).toEqual({
    defaultDestinationId: null,
    catchAllDestinationIds: [],
    defaultGenerationMode: "random",
    defaultSiteRandomLength: 6,
    defaultRandomLength: 12,
    defaultIncrementalPrefix: false,
  });
  expect(settings.blockedSenderAddresses).toEqual(["blocked@example.com"]);
  expect(
    vi.mocked(api).mock.calls.filter(([path, init]) => path === "/settings" && !init?.method),
  ).toHaveLength(2);
});

it("preserves unsaved form edits when adding a domain refreshes settings", async () => {
  let settings: Settings = {
    domains: [],
    emailWorkerMetricsUrl: "",
    defaultDestinationId: null,
    catchAllDestinationIds: [],
    defaultGenerationMode: "random",
    defaultSiteRandomLength: 6,
    defaultRandomLength: 12,
    defaultIncrementalPrefix: false,
    blockedSenderAddresses: [],
    blockedSenderDomains: [],
    blockedSubjectPatterns: [],
    allBlockedSubjectPatterns: [],
    lastDestinationSyncAt: null,
    destinations: [],
  };
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path === "/domains" && init?.method === "POST") {
      const { domain } = JSON.parse(init.body as string) as { domain: string };
      settings = {
        ...settings,
        domains: [
          ...settings.domains,
          {
            id: "dom_1",
            domain,
            isDefault: true,
            verified: false,
            createdAt: "2026-01-01",
            updatedAt: "2026-01-01",
          },
        ],
      };
      return { id: "dom_1", domain };
    }
    return { ...settings };
  });
  renderPage();
  const randomLength = (await screen.findByLabelText("Random length")) as HTMLInputElement;
  fireEvent.change(randomLength, { target: { value: "16" } });
  expect(randomLength.value).toBe("16");
  fireEvent.change(screen.getByLabelText("New domain"), {
    target: { value: "new.example.com" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add domain" }));
  await screen.findByText("new.example.com");
  expect(randomLength.value).toBe("16");
});
