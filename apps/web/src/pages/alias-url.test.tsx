import type { Alias, Settings } from "@maskly/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api.js";
import { AliasesPage } from "./aliases.js";

vi.mock("../api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api.js")>();
  return { ...actual, api: vi.fn() };
});

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: () => ({
    getVirtualItems: () => [],
    getTotalSize: () => 0,
  }),
}));

const timestamp = "2026-01-01T00:00:00.000Z";

function domain(id: string, name: string, isDefault: boolean, verified = true) {
  return { id, domain: name, isDefault, verified, createdAt: timestamp, updatedAt: timestamp };
}

function settings(overrides: Partial<Settings> = {}): Settings {
  return {
    domains: [domain("first", "first.test", false), domain("default", "default.test", true)],
    emailWorkerMetricsUrl: "",
    defaultDestinationId: "destination-default",
    catchAllDestinationIds: [],
    defaultGenerationMode: "random",
    defaultSiteRandomLength: 10,
    defaultRandomLength: 14,
    defaultIncrementalPrefix: true,
    blockedSenderAddresses: [],
    blockedSenderDomains: [],
    blockedSubjectPatterns: [],
    allBlockedSubjectPatterns: [],
    lastDestinationSyncAt: null,
    destinations: [
      { id: "destination-first", email: "first@example.test", status: "verified" },
      { id: "destination-default", email: "default@example.test", status: "verified" },
    ],
    ...overrides,
  };
}

function alias(localPart = "created-alias"): Alias {
  return {
    id: "created-id",
    localPart,
    domain: "default.test",
    fullAddress: `${localPart}@default.test`,
    label: "amazon",
    siteUrl: "https://www.amazon.co.uk/orders",
    siteKey: "amazon.co.uk",
    note: null,
    blockedSubjectPatterns: [],
    status: "active",
    generationMode: "site_random",
    randomLength: 10,
    destinationIds: ["destination-default"],
    destinations: [
      { id: "destination-default", email: "default@example.test", status: "verified" },
    ],
    createdAt: timestamp,
    updatedAt: timestamp,
    deletedAt: null,
    lastReceivedAt: null,
    receiveCount: 0,
  };
}

function LocationProbe({ revisit }: { revisit: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="location">{`${location.pathname}${location.search}${location.hash}`}</output>
      <button type="button" onClick={() => navigate(-1)}>
        Back in history
      </button>
      <button type="button" onClick={() => navigate(1)}>
        Forward in history
      </button>
      <button type="button" onClick={() => navigate(revisit)}>
        Revisit query URL
      </button>
    </>
  );
}

function renderPage(entries: string[], options: { client?: QueryClient; revisit?: string } = {}) {
  const client =
    options.client ??
    new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
  const page = (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={entries}>
        <AliasesPage />
        <LocationProbe revisit={options.revisit ?? "/aliases"} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  return { client, ...render(<StrictMode>{page}</StrictMode>) };
}

function mockApi(defaults = settings(), created = alias()) {
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path === "/settings") return defaults;
    if (path === "/aliases" && init?.method === "POST") return created;
    if (path.startsWith("/aliases")) return { items: [], page: 1, total: 0, totalPages: 1 };
    throw new Error(`Unexpected API call: ${path}`);
  });
}

function postCalls() {
  return vi
    .mocked(api)
    .mock.calls.filter(([path, init]) => path === "/aliases" && init?.method === "POST");
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("consumes siteUrl before settings, creates once with verified defaults, and only replays on explicit revisit", async () => {
  const siteUrl = "https://www.amazon.co.uk/orders?sort=1";
  const trigger = `/aliases?keep=1&siteUrl=${encodeURIComponent(siteUrl)}&other=2#section`;
  const pendingSettings = Promise.withResolvers<Settings>();
  const created = alias();
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path === "/settings") return pendingSettings.promise;
    if (path === "/aliases" && init?.method === "POST") return created;
    if (path.startsWith("/aliases")) return { items: [], page: 1, total: 0, totalPages: 1 };
    throw new Error(`Unexpected API call: ${path}`);
  });
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));

  const { client, unmount } = renderPage(["/before?previous=1", trigger], {
    revisit: trigger,
  });
  const loading = await screen.findByRole("dialog", { name: "Creating alias" });
  expect(loading).toBeTruthy();
  await waitFor(() =>
    expect(screen.getByTestId("location").textContent).toBe("/aliases?keep=1&other=2#section"),
  );
  expect(postCalls()).toHaveLength(0);

  await act(async () => {
    pendingSettings.resolve(settings());
    await pendingSettings.promise;
  });
  const createdDialog = within(await screen.findByRole("dialog", { name: "Alias created" }));
  const [post] = postCalls();
  expect(postCalls()).toHaveLength(1);
  expect(JSON.parse(post![1]!.body as string)).toMatchObject({
    generationMode: "site_random",
    siteName: "amazon",
    label: "amazon",
    siteUrl,
    domain: "default.test",
    destinationIds: ["destination-default"],
    randomLength: 10,
    incrementalPrefix: true,
  });
  const address = createdDialog.getByRole("button", { name: created.fullAddress });
  expect(createdDialog.getByRole("button", { name: "Delete" })).toBeTruthy();
  expect(createdDialog.getAllByRole("button", { name: "Close" })).toHaveLength(2);
  fireEvent.click(address);
  expect(await createdDialog.findByText("Copied!")).toBeTruthy();
  expect(writeText).toHaveBeenCalledWith(created.fullAddress);

  await act(() => client.invalidateQueries({ queryKey: ["settings"] }));
  expect(postCalls()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Back in history" }));
  await waitFor(() =>
    expect(screen.getByTestId("location").textContent).toBe("/before?previous=1"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Forward in history" }));
  await waitFor(() =>
    expect(screen.getByTestId("location").textContent).toBe("/aliases?keep=1&other=2#section"),
  );
  expect(postCalls()).toHaveLength(1);

  fireEvent.click(screen.getByRole("button", { name: "Revisit query URL" }));
  await waitFor(() => expect(postCalls()).toHaveLength(2));
  await screen.findByRole("dialog", { name: "Alias created" });
  const reloadUrl = screen.getByTestId("location").textContent!;
  unmount();
  renderPage([reloadUrl]);
  await screen.findByText("No aliases here");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(postCalls()).toHaveLength(2);
});

it("does not create on an ordinary queryless visit", async () => {
  mockApi();
  renderPage(["/aliases?campaign=spring#top"]);
  await screen.findByText("No aliases here");
  expect(postCalls()).toHaveLength(0);
});

it.each(["", "not a URL", "ftp://example.test/path", "https://user:pass@example.test/path"])(
  "rejects invalid siteUrl %j without posting",
  async (siteUrl) => {
    mockApi();
    renderPage([`/aliases?siteUrl=${encodeURIComponent(siteUrl)}`]);
    const form = within(await screen.findByRole("dialog", { name: "Create alias" }));
    expect(form.getByRole("textbox", { name: "Site URL" })).toHaveProperty("value", siteUrl);
    expect(postCalls()).toHaveLength(0);
  },
);

it.each([
  ["no designated default domain", settings({ domains: [domain("first", "first.test", false)] })],
  [
    "unverified default domain",
    settings({ domains: [domain("default", "default.test", true, false)] }),
  ],
  ["no default destination", settings({ defaultDestinationId: null })],
  [
    "unverified default destination",
    settings({
      destinations: [
        { id: "destination-default", email: "default@example.test", status: "pending" },
      ],
    }),
  ],
] as const)("does not post when there is %s", async (_case, defaults) => {
  mockApi(defaults);
  renderPage([`/aliases?siteUrl=${encodeURIComponent("https://www.amazon.co.uk")}`]);
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Creating alias" })).toBeNull());
  expect(postCalls()).toHaveLength(0);
  const form = within(await screen.findByRole("dialog", { name: "Create alias" }));
  expect(form.getByRole("textbox", { name: "Site name" })).toHaveProperty("value", "amazon");
  expect(postCalls()).toHaveLength(0);
});

it("shows an editable derived form after a failed request and does not retry automatically", async () => {
  const defaults = settings();
  const create = vi.fn().mockRejectedValueOnce(new Error("POST failed")).mockResolvedValue(alias());
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path === "/settings") return defaults;
    if (path === "/aliases" && init?.method === "POST") return create();
    if (path.startsWith("/aliases")) return { items: [], page: 1, total: 0, totalPages: 1 };
    throw new Error(`Unexpected API call: ${path}`);
  });
  const { client } = renderPage([
    `/aliases?siteUrl=${encodeURIComponent("https://www.amazon.co.uk/orders")}`,
  ]);
  const form = within(await screen.findByRole("dialog", { name: "Create alias" }));
  expect(await form.findByText("POST failed")).toBeTruthy();
  expect(form.getByRole("textbox", { name: "Site URL" })).toHaveProperty(
    "value",
    "https://www.amazon.co.uk/orders",
  );
  expect(form.getByRole("textbox", { name: "Site name" })).toHaveProperty("value", "amazon");
  expect(form.getByRole("textbox", { name: "Label" })).toHaveProperty("value", "amazon");
  expect(form.getByRole("spinbutton", { name: "Random length" })).toHaveProperty("value", "10");
  expect(form.getByRole("checkbox", { name: "Use next number" })).toHaveProperty("checked", true);
  expect(form.getByRole("combobox", { name: "Domain" })).toHaveProperty("value", "default.test");
  expect(form.getByRole("checkbox", { name: "default@example.test" })).toHaveProperty(
    "checked",
    true,
  );
  expect(postCalls()).toHaveLength(1);
  await act(() => client.invalidateQueries({ queryKey: ["settings"] }));
  expect(postCalls()).toHaveLength(1);
  fireEvent.change(form.getByRole("textbox", { name: "Label" }), {
    target: { value: "Retry label" },
  });
  fireEvent.click(form.getByRole("button", { name: "Create alias" }));
  await screen.findByRole("dialog", { name: "Alias created" });
  expect(postCalls()).toHaveLength(2);
  expect(JSON.parse(postCalls()[1]![1]!.body as string).label).toBe("Retry label");
});

it("does not post if the dialog is cancelled while URL preparation is pending", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["settings"], settings());
  mockApi();
  renderPage([`/aliases?siteUrl=${encodeURIComponent("https://www.amazon.co.uk")}`], { client });
  const loading = within(screen.getByRole("dialog", { name: "Creating alias" }));
  fireEvent.click(loading.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => {
    await import("@maskly/shared/site-key");
  });
  expect(postCalls()).toHaveLength(0);
});

it("does not post if cancelled while settings are loading", async () => {
  const pending = Promise.withResolvers<Settings>();
  vi.mocked(api).mockImplementation(async (path) =>
    path === "/settings" ? pending.promise : { items: [], page: 1, total: 0, totalPages: 1 },
  );
  renderPage(["/aliases?siteUrl=https%3A%2F%2Fexample.com"]);
  const loading = within(await screen.findByRole("dialog", { name: "Creating alias" }));
  fireEvent.click(loading.getByRole("button", { name: "Close" }));
  await act(async () => {
    pending.resolve(settings());
    await pending.promise;
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(postCalls()).toHaveLength(0);
});

it("shows settings errors without automatically creating after recovery", async () => {
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === "/settings") throw new Error("Settings unavailable");
    return { items: [], page: 1, total: 0, totalPages: 1 };
  });
  const { client } = renderPage(["/aliases?siteUrl=https%3A%2F%2Fexample.com"]);
  const form = within(await screen.findByRole("dialog", { name: "Create alias" }));
  expect(await form.findByText("Settings unavailable")).toBeTruthy();
  mockApi();
  await act(() => client.invalidateQueries({ queryKey: ["settings"] }));
  expect(postCalls()).toHaveLength(0);
  expect(screen.getByRole("dialog", { name: "Create alias" })).toBeTruthy();
});

it("keeps a manually typed site name when the URL lookup resolves afterwards", async () => {
  mockApi(settings({ defaultGenerationMode: "site_random" }));
  renderPage(["/aliases"]);
  fireEvent.click(await screen.findByRole("button", { name: "Create alias" }));
  const form = within(await screen.findByRole("dialog", { name: "Create alias" }));
  await waitFor(() => expect(form.getByRole("textbox", { name: "Site name" })).toBeTruthy());
  fireEvent.change(form.getByRole("textbox", { name: "Site URL" }), {
    target: { value: "https://www.amazon.co.uk/orders" },
  });
  fireEvent.change(form.getByRole("textbox", { name: "Site name" }), {
    target: { value: "my-shop" },
  });
  await act(async () => {
    await import("@maskly/shared/site-key");
  });
  expect(form.getByRole("textbox", { name: "Site name" })).toHaveProperty("value", "my-shop");
});
