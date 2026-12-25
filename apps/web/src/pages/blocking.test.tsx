import type { Alias, BlockingSettings } from "@maskly/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api.js";
import { BlockingPage } from "./blocking.js";

vi.mock("../api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api.js")>();
  return { ...actual, api: vi.fn() };
});

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({
    count,
    getItemKey,
  }: {
    count: number;
    getItemKey: (index: number) => string;
  }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: getItemKey(index),
        start: index * 54,
        size: 54,
        end: (index + 1) * 54,
      })),
    getTotalSize: () => count * 54,
    measureElement: () => undefined,
  }),
}));

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <BlockingPage />
    </QueryClientProvider>,
  );
}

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

  renderPage();
  await screen.findByRole("heading", { name: "Blocking" });
  rejectAliases(new Error("Could not load aliases."));

  await screen.findByText("Could not load aliases.");
});

it("searches alias local parts and resets pagination when the search changes", async () => {
  const settings: BlockingSettings = {
    blockedSenderAddresses: [],
    blockedSenderDomains: [],
    blockedSubjectPatterns: [],
    allBlockedSubjectPatterns: [],
  };
  const match = makeAlias("als_match", "tsuuko");
  const unrelated = makeAlias("als_shop", "shop");
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === "/blocking") return settings;
    const params = new URL(path, "https://maskly.test").searchParams;
    const searching = params.has("local_part");
    const page = Number(params.get("page"));
    return {
      items: searching ? [match] : page === 1 ? [unrelated] : [],
      page,
      totalPages: searching ? 1 : 2,
    };
  });

  renderPage();
  fireEvent.click(await screen.findByRole("tab", { name: /Per alias/ }));
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(expect.stringContaining("page=2"), expect.anything()),
  );
  fireEvent.change(screen.getByLabelText("Choose an alias"), { target: { value: "tsuuko" } });
  await screen.findByRole("option", { name: /tsuuko@example.test/ });
  expect(screen.queryByRole("option", { name: /shop@example.test/ })).toBeNull();
  expect(api).toHaveBeenCalledWith(
    "/aliases?status=active&limit=100&page=1&local_part=tsuuko",
    expect.anything(),
  );
});

it("debounces alias search requests while typing", async () => {
  const settings: BlockingSettings = {
    blockedSenderAddresses: [],
    blockedSenderDomains: [],
    blockedSubjectPatterns: [],
    allBlockedSubjectPatterns: [],
  };
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === "/blocking") return settings;
    if (path.startsWith("/aliases?")) return { items: [], page: 1, totalPages: 1 };
    throw new Error(`Unexpected request: ${path}`);
  });
  renderPage();
  fireEvent.click(await screen.findByRole("tab", { name: /Per alias/ }));
  const search = screen.getByLabelText("Choose an alias");
  fireEvent.change(search, { target: { value: "t" } });
  fireEvent.change(search, { target: { value: "tsuuko" } });
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(
      "/aliases?status=active&limit=100&page=1&local_part=tsuuko",
      expect.anything(),
    ),
  );
  const searches = vi.mocked(api).mock.calls.filter(([path]) => path.includes("local_part="));
  expect(searches).toHaveLength(1);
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

  renderPage();
  fireEvent.click(await screen.findByRole("tab", { name: /Per alias/ }));

  const options = await screen.findAllByRole("option");
  expect(options.map((option) => option.textContent)).toEqual([
    expect.stringContaining(mostRules.fullAddress),
    expect.stringContaining(fewRules.fullAddress),
  ]);
});

it("shows an alias load error when infinite scrolling reaches the next page", async () => {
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

  renderPage();
  await screen.findByRole("tab", { name: /Per alias/ });
  fireEvent.click(screen.getByRole("tab", { name: /Per alias/ }));
  await screen.findByRole("option", { name: new RegExp(firstAlias.fullAddress) });
  await screen.findByText("Could not load aliases page 2.");
});

it("shows a refresh error after saving a global rule", async () => {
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

  renderPage();
  await screen.findByRole("tab", { name: /All mail/ });
  fireEvent.change(screen.getByLabelText("Pattern"), { target: { value: "Newsletter" } });
  fireEvent.click(screen.getByRole("button", { name: "Add block" }));
  await screen.findByText("newsletter");

  await screen.findByText("Blocking settings were saved, but could not be refreshed.");
  expect(screen.queryByText("Blocking settings saved.")).toBeNull();
  expect(screen.getByText("newsletter")).toBeTruthy();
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

  renderPage();
  await screen.findByRole("tab", { name: /Unregistered/ });
  expect(screen.queryByRole("button", { name: "Save blocking settings" })).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: /Unregistered/ }));
  fireEvent.change(screen.getByLabelText("Pattern"), { target: { value: " Newsletter " } });
  fireEvent.click(screen.getByRole("button", { name: "Add block" }));
  await screen.findByText("newsletter");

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

  renderPage();
  await screen.findByRole("tab", { name: /Per alias/ });
  fireEvent.click(screen.getByRole("tab", { name: /Per alias/ }));
  await screen.findByRole("option", { name: new RegExp(firstPage[0]!.fullAddress) });
  await screen.findByRole("option", { name: new RegExp(laterAlias.fullAddress) });
  fireEvent.click(screen.getByRole("option", { name: new RegExp(laterAlias.fullAddress) }));
  fireEvent.change(screen.getByLabelText("Pattern"), { target: { value: "Newsletter" } });
  fireEvent.click(screen.getByRole("button", { name: "Add block" }));
  await screen.findByText("newsletter");

  await waitFor(() => expect(savedPatterns).toEqual(["newsletter"]));
  await screen.findByText("Blocking settings saved.");
});

it("keeps the selected alias while saving an alias rule", async () => {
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

  renderPage();
  await screen.findByRole("tab", { name: /Per alias/ });
  fireEvent.click(screen.getByRole("tab", { name: /Per alias/ }));
  await screen.findByRole("option", { name: new RegExp(firstAlias.fullAddress) });
  fireEvent.change(screen.getByLabelText("Pattern"), { target: { value: "Newsletter" } });
  fireEvent.click(screen.getByRole("button", { name: "Add block" }));
  expect(screen.queryByText("newsletter")).toBeNull();
  await waitFor(() =>
    expect(api).toHaveBeenCalledWith(`/aliases/${firstAlias.id}`, expect.anything()),
  );

  await waitFor(() =>
    expect(
      screen
        .getByRole("option", { name: new RegExp(firstAlias.fullAddress) })
        .getAttribute("aria-selected"),
    ).toBe("true"),
  );

  resolvePatch({ ...firstAlias, blockedSubjectPatterns: ["newsletter"] });
  await screen.findByText("Blocking settings saved.");
});

it.each(["all", "unregistered", "alias"] as const)(
  "keeps %s rules unchanged when adding or removing fails",
  async (scope) => {
    const settings: BlockingSettings = {
      blockedSenderAddresses: [],
      blockedSenderDomains: [],
      blockedSubjectPatterns: ["existing"],
      allBlockedSubjectPatterns: ["existing"],
    };
    const alias = { ...makeAlias("als_example", "mail"), blockedSubjectPatterns: ["existing"] };
    vi.mocked(api).mockImplementation(async (path, init) => {
      if (init?.method === "PATCH") throw new Error("Could not save rule.");
      if (path.startsWith("/aliases?")) return { items: [alias], page: 1, totalPages: 1 };
      return settings;
    });
    renderPage();
    fireEvent.click(
      await screen.findByRole("tab", {
        name:
          scope === "alias" ? /Per alias/ : scope === "unregistered" ? /Unregistered/ : /All mail/,
      }),
    );
    await screen.findByRole("button", { name: "Remove existing" });
    fireEvent.change(screen.getByLabelText("Pattern"), { target: { value: "newsletter" } });
    fireEvent.click(screen.getByRole("button", { name: "Add block" }));
    await screen.findByText("Could not save rule.");
    expect(screen.queryByText("newsletter")).toBeNull();
    expect((screen.getByLabelText("Pattern") as HTMLInputElement).value).toBe("newsletter");
    fireEvent.click(screen.getByRole("button", { name: "Remove existing" }));
    await waitFor(() =>
      expect(vi.mocked(api).mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(
        2,
      ),
    );
    await screen.findByText("Could not save rule.");
    expect(screen.getByRole("button", { name: "Remove existing" })).toBeTruthy();
    expect(screen.queryByText("Blocking settings saved.")).toBeNull();
  },
);

it("keeps a saved alias rule when refreshing aliases fails", async () => {
  const settings: BlockingSettings = {
    blockedSenderAddresses: [],
    blockedSenderDomains: [],
    blockedSubjectPatterns: [],
    allBlockedSubjectPatterns: [],
  };
  const alias = makeAlias("als_example", "mail");
  let gets = 0;
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (init?.method === "PATCH") return { ...alias, blockedSubjectPatterns: ["newsletter"] };
    if (path.startsWith("/aliases?")) {
      if (++gets > 1) throw new Error("Could not refresh aliases.");
      return { items: [alias], page: 1, totalPages: 1 };
    }
    return settings;
  });
  renderPage();
  fireEvent.click(await screen.findByRole("tab", { name: /Per alias/ }));
  await screen.findByRole("option", { name: /mail@example.test/ });
  fireEvent.change(screen.getByLabelText("Pattern"), { target: { value: "newsletter" } });
  fireEvent.click(screen.getByRole("button", { name: "Add block" }));
  await screen.findByText("Blocking settings saved.");
  await screen.findByText("Could not refresh aliases.");
  expect(screen.getByRole("button", { name: "Remove newsletter" })).toBeTruthy();
});
