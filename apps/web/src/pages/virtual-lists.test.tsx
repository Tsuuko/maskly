import type { Alias, FailedInboxItem, NumberingSite } from "@maskly/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { api, download } from "../api.js";
import { AliasesPage } from "./aliases.js";
import { FailedInboxPage } from "./failed-inbox.js";
import { NumberingPage } from "./numbering.js";

vi.mock("../api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api.js")>();
  return { ...actual, api: vi.fn(), download: vi.fn() };
});

vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({
    count,
    getItemKey,
  }: {
    count: number;
    getItemKey: (index: number) => string;
  }) => {
    const items = Array.from({ length: count }, (_, index) => ({
      index,
      key: getItemKey(index),
      start: index * 84,
      size: 84,
      end: (index + 1) * 84,
    }));
    return {
      getVirtualItems: () => items,
      getTotalSize: () => count * 84,
      measureElement: () => undefined,
      measure: () => undefined,
    };
  },
}));

function renderPage(page: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{page}</MemoryRouter>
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
    destinationIds: ["destination"],
    destinations: [{ id: "destination", email: "destination@example.test", status: "verified" }],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
    lastReceivedAt: null,
    receiveCount: 0,
  };
}

function makeFailedItem(id: string): FailedInboxItem {
  return {
    id,
    receiveLogId: null,
    aliasId: null,
    receivedAt: "2026-01-01T00:00:00.000Z",
    rcptTo: `${id}@example.test`,
    aliasStatus: "unregistered",
    routeType: "catch_all",
    mailFrom: "sender@example.test",
    headerFrom: "sender@example.test",
    subject: `Subject ${id}`,
    messageId: null,
    rawSize: 12,
    failedDestinations: [
      {
        destinationId: "destination",
        email: "destination@example.test",
        errorCode: "TEMPORARY",
        errorMessage: "Delivery failed",
      },
    ],
    errorSummary: "Delivery failed",
    r2Key: `failed/${id}`,
    status: "unread",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeSite(siteKey: string): NumberingSite {
  return {
    siteKey,
    aliasCount: 1,
    nextNumber: 1,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("renders aliases and loads the next page", async () => {
  const first = makeAlias("alias-first", "first");
  const second = makeAlias("alias-second", "second");
  vi.mocked(api).mockImplementation(async (path) => {
    const page = new URL(path, "https://maskly.test").searchParams.get("page");
    return page === "2"
      ? { items: [second], page: 2, total: 2, totalPages: 2 }
      : { items: [first], page: 1, total: 2, totalPages: 2 };
  });

  renderPage(<AliasesPage />);

  expect(await screen.findByText(first.fullAddress)).toBeTruthy();
  expect(await screen.findByText(second.fullAddress)).toBeTruthy();
});

it("shows the created address until dismissed, supports copying and deletion, and leaves edits unchanged", async () => {
  const alias = makeAlias("created", "generated-address");
  let items: Alias[] = [];
  const save = vi
    .fn()
    .mockRejectedValueOnce(new Error("Could not create alias"))
    .mockResolvedValue(alias);
  const remove = vi
    .fn()
    .mockRejectedValueOnce(new Error("Could not delete alias"))
    .mockResolvedValue(undefined);
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path === "/settings") {
      return {
        domains: [{ domain: "example.test", isDefault: true }],
        destinations: alias.destinations,
        defaultDestinationId: "destination",
        defaultGenerationMode: "random",
        defaultRandomLength: 12,
        defaultIncrementalPrefix: false,
      };
    }
    if (init?.method === "POST" || init?.method === "PATCH") {
      const result = await save();
      items = [alias];
      return result;
    }
    if (init?.method === "DELETE") {
      expect(path).toBe(`/aliases/${alias.id}`);
      await remove();
      items = [];
      return undefined;
    }
    return { items, page: 1, total: items.length, totalPages: 1 };
  });
  const writeText = vi
    .fn()
    .mockRejectedValueOnce(new Error("Permission denied"))
    .mockResolvedValue(undefined);
  vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));

  renderPage(<AliasesPage />);
  await screen.findByText("No aliases here");
  fireEvent.click(screen.getByRole("button", { name: "Create alias" }));
  const form = within(screen.getByRole("dialog", { name: "Create alias" }));
  await waitFor(() =>
    expect((form.getByRole("button", { name: "Create alias" }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(form.getByRole("button", { name: "Create alias" }));
  expect(await form.findByText("Could not create alias")).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "Alias created" })).toBeNull();

  fireEvent.click(form.getByRole("button", { name: "Create alias" }));
  const completed = within(await screen.findByRole("dialog", { name: "Alias created" }));
  const address = completed.getByRole("button", { name: alias.fullAddress });
  await waitFor(() =>
    expect(screen.getAllByRole("button", { name: alias.fullAddress })).toHaveLength(2),
  );
  expect(completed.getByRole("status").textContent).toBe("Tap the address to copy");
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.click(address);
  expect(
    await completed.findByText("Could not copy the address. Select it and copy it manually."),
  ).toBeTruthy();
  expect(completed.getByRole("status").textContent).toBe("Tap the address to copy");
  fireEvent.click(address);
  expect(await completed.findByText("Copied!")).toBeTruthy();
  expect(address.textContent).toBe(alias.fullAddress);
  expect(writeText).toHaveBeenLastCalledWith(alias.fullAddress);
  expect(
    completed.queryByText("Could not copy the address. Select it and copy it manually."),
  ).toBeNull();
  const pendingCopy = Promise.withResolvers<void>();
  writeText.mockReturnValueOnce(pendingCopy.promise);
  fireEvent.click(address);
  expect(completed.getByRole("status").textContent).toBe("Copied!");
  expect(address.textContent).toBe(alias.fullAddress);
  expect(writeText).toHaveBeenCalledTimes(3);
  await act(async () => {
    pendingCopy.resolve();
    await pendingCopy.promise;
  });
  expect(completed.getByRole("status").textContent).toBe("Copied!");
  writeText.mockRejectedValueOnce(new Error("Permission denied"));
  fireEvent.click(address);
  expect(await completed.findByText("Tap the address to copy")).toBeTruthy();
  fireEvent.click(completed.getAllByRole("button", { name: "Close" }).at(-1)!);
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Create alias" }));
  expect(screen.getByRole("dialog", { name: "Create alias" })).toBeTruthy();
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Create alias" }));
  const created = within(await screen.findByRole("dialog", { name: "Alias created" }));
  fireEvent.click(created.getByRole("button", { name: "Delete" }));
  expect((created.getByRole("button", { name: "Deleting…" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect(await created.findByText("Could not delete alias")).toBeTruthy();
  expect(created.getByRole("button", { name: alias.fullAddress })).toBeTruthy();
  fireEvent.click(created.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await screen.findByText("No aliases here")).toBeTruthy();
  expect(remove).toHaveBeenCalledTimes(2);
});
it("renders failed inbox items and loads the next page", async () => {
  const first = makeFailedItem("failed-first");
  const second = makeFailedItem("failed-second");
  vi.mocked(api).mockImplementation(async (path) => {
    const page = new URL(path, "https://maskly.test").searchParams.get("page");
    return page === "2"
      ? { items: [second], page: 2, totalPages: 2 }
      : { items: [first], page: 1, totalPages: 2 };
  });

  renderPage(<FailedInboxPage />);

  expect(await screen.findByText(first.rcptTo)).toBeTruthy();
  expect(await screen.findByText(second.rcptTo)).toBeTruthy();
});

it("renders numbering sites and loads the next page", async () => {
  const first = makeSite("first.example");
  const second = makeSite("second.example");
  vi.mocked(api).mockImplementation(async (path) => {
    const page = new URL(path, "https://maskly.test").searchParams.get("page");
    return page === "2"
      ? { items: [second], page: 2, totalPages: 2 }
      : { items: [first], page: 1, totalPages: 2 };
  });

  renderPage(<NumberingPage />);

  expect(await screen.findAllByText(first.siteKey)).toHaveLength(2);
  expect(await screen.findByText(second.siteKey)).toBeTruthy();
  expect((screen.getByRole("spinbutton") as HTMLInputElement).value).toBe("1");
});

it.each([
  ["aliases", "Bulk Delete"],
  ["aliases", "Bulk Disable"],
  ["failed-inbox", "Delete permanently"],
  ["failed-inbox", "Mark read"],
  ["failed-inbox", "Archive"],
] as const)(
  "refreshes %s after mixed bulk %s results and keeps failed and unrelated selections",
  async (resource, action) => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const items =
      resource === "aliases"
        ? [makeAlias("first", "first"), makeAlias("second", "second"), makeAlias("third", "third")]
        : [makeFailedItem("first"), makeFailedItem("second"), makeFailedItem("third")];
    let remaining: Array<Alias | FailedInboxItem> = items;
    let gets = 0;
    let retry = false;
    let resolveFirst!: () => void;
    const first = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });
    vi.mocked(api).mockImplementation(async (path, init) => {
      if (!init?.method) {
        gets++;
        return { items: remaining, page: 1, total: remaining.length, totalPages: 1 };
      }
      if (path.endsWith("/first")) {
        await first;
        remaining = remaining.filter((item) => item.id !== "first");
        return {};
      }
      if (!retry) throw new Error("Could not update second.");
      remaining = remaining.filter((item) => item.id !== "second");
      return {};
    });
    renderPage(resource === "aliases" ? <AliasesPage /> : <FailedInboxPage />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select first@example.test" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select second@example.test" }));
    const bulkButton = () => screen.getAllByRole("button", { name: action })[0]!;
    fireEvent.click(bulkButton());
    await waitFor(() =>
      expect(vi.mocked(api).mock.calls.filter(([, init]) => init?.method)).toHaveLength(2),
    );
    expect(gets).toBe(1);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select third@example.test" }));
    resolveFirst();
    await screen.findByText(/1 of 2 .* could not be updated\. Could not update second\./);
    expect(gets).toBe(2);
    expect(screen.getByText("2 selected")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Select first@example.test" })).toBeNull();
    expect(
      (screen.getByRole("checkbox", { name: "Select second@example.test" }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    expect(
      (screen.getByRole("checkbox", { name: "Select third@example.test" }) as HTMLInputElement)
        .checked,
    ).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select third@example.test" }));
    retry = true;
    fireEvent.click(bulkButton());
    await waitFor(() => expect(gets).toBe(3));
    await waitFor(() =>
      expect(screen.queryByRole("checkbox", { name: "Select second@example.test" })).toBeNull(),
    );
    expect(screen.queryByText(/could not be updated/)).toBeNull();
    expect(
      vi
        .mocked(api)
        .mock.calls.filter(([, init]) => init?.method)
        .map(([path]) => path),
    ).toEqual([`/${resource}/first`, `/${resource}/second`, `/${resource}/second`]);
  },
);

it("keeps numbering search available while loading and after no matches", async () => {
  const site = makeSite("example.test");
  const page = { items: [site], page: 1, totalPages: 1 };
  let resolveInitial!: (value: typeof page) => void;
  let resolveSearch!: (value: typeof page) => void;
  const initial = new Promise<typeof page>((resolve) => {
    resolveInitial = resolve;
  });
  const searched = new Promise<typeof page>((resolve) => {
    resolveSearch = resolve;
  });
  vi.mocked(api).mockImplementation(async (path) =>
    new URL(path, "https://maskly.test").searchParams.get("q") ? searched : initial,
  );
  renderPage(<NumberingPage />);
  const input = screen.getByRole("textbox", { name: "Search sites" });
  expect(screen.getByText("Loading numbering settings…")).toBeTruthy();
  resolveInitial(page);
  await screen.findByRole("region", { name: "Numbering for example.test" });
  fireEvent.change(input, { target: { value: "no-match" } });
  await screen.findByText("Loading numbering settings…");
  expect(screen.getByRole("textbox", { name: "Search sites" })).toBe(input);
  resolveSearch({ ...page, items: [] });
  await screen.findByText("No matching sites");
  expect(screen.getByRole("textbox", { name: "Search sites" })).toBe(input);
  fireEvent.change(input, { target: { value: "" } });
  await screen.findByRole("region", { name: "Numbering for example.test" });
  expect(screen.queryByText("No matching sites")).toBeNull();
  expect(screen.getByRole("spinbutton")).toBeTruthy();
});

it("opens failed mail, gates external images, downloads files and closes after confirmed deletion", async () => {
  const item = makeFailedItem("mail");
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.mocked(download).mockResolvedValue(undefined);
  let deleted = false;
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (init?.method === "DELETE") {
      deleted = true;
      return;
    }
    if (path === "/failed-inbox/mail")
      return {
        ...item,
        status: "read",
        body: {
          html: '<img data-external-src="https://example.test/pixel">',
          hasExternalImages: true,
          attachments: [{ index: 3, filename: "order.txt", mimeType: "text/plain", size: 5 }],
          headers: [{ key: "subject", value: "Order" }],
        },
      };
    return { items: deleted ? [] : [item], page: 1, totalPages: 1 };
  });
  renderPage(
    <Routes>
      <Route path="/" element={<FailedInboxPage />} />
      <Route path="/failed-inbox/:id?" element={<FailedInboxPage />} />
    </Routes>,
  );
  fireEvent.click(await screen.findByText(item.rcptTo));
  const frame = (await screen.findByTitle("Sanitized email body")) as HTMLIFrameElement;
  const image = () =>
    new DOMParser().parseFromString(frame.srcdoc, "text/html").querySelector("img")!;
  expect(image().hasAttribute("src")).toBe(false);
  const toggle = screen.getByLabelText("Load external images");
  fireEvent.click(toggle);
  expect(image().getAttribute("src")).toBe("https://example.test/pixel");
  expect(image().getAttribute("referrerpolicy")).toBe("no-referrer");
  fireEvent.click(toggle);
  expect(image().hasAttribute("src")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Download raw MIME" }));
  fireEvent.click(screen.getByRole("button", { name: "Download order.txt" }));
  expect(vi.mocked(download).mock.calls).toEqual([
    ["/api/failed-inbox/mail/raw"],
    ["/api/failed-inbox/mail/attachments/3"],
  ]);
  const remove = screen.getByRole("button", { name: "Delete" });
  fireEvent.click(remove);
  expect(deleted).toBe(false);
  fireEvent.click(remove);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(api).toHaveBeenCalledWith("/failed-inbox/mail", { method: "DELETE" });
  await waitFor(() => expect(screen.queryByTitle("Sanitized email body")).toBeNull());
  await waitFor(() => expect(screen.queryByText(item.rcptTo)).toBeNull());
});

it.each([
  ["Mark read", "read"],
  ["Archive", "archived"],
])("applies %s to one failed message and refreshes the unread list", async (action, status) => {
  const item = makeFailedItem("mail");
  let updated = false;
  vi.mocked(api).mockImplementation(async (_, init) => {
    if (init?.method) {
      updated = true;
      return {};
    }
    return { items: updated ? [] : [item], page: 1, totalPages: 1 };
  });
  renderPage(<FailedInboxPage />);
  const row = await screen.findByRole("row", { name: /mail@example.test/ });
  fireEvent.click(within(row).getByRole("button", { name: action }));
  expect(api).toHaveBeenCalledWith("/failed-inbox/mail", {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
  await waitFor(() => expect(screen.queryByText(item.rcptTo)).toBeNull());
});

it("disables only selected aliases and clears selection after success", async () => {
  const items = ["one", "two", "three"].map((id) => makeAlias(id, id));
  const disabled = new Set<string>();
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (init?.method) {
      disabled.add(path);
      return {};
    }
    return {
      items: items.filter((item) => !disabled.has("/aliases/" + item.id)),
      page: 1,
      totalPages: 1,
    };
  });
  renderPage(<AliasesPage />);
  for (const id of ["one", "three"])
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Select " + id + "@example.test" }),
    );
  fireEvent.click(screen.getByRole("button", { name: "Bulk Disable" }));
  await waitFor(() => expect(screen.queryByText("2 selected")).toBeNull());
  expect(disabled).toEqual(new Set(["/aliases/one", "/aliases/three"]));
  for (const path of disabled)
    expect(api).toHaveBeenCalledWith(path, {
      method: "PATCH",
      body: JSON.stringify({ status: "disabled" }),
    });
  expect(screen.getByRole("checkbox", { name: "Select two@example.test" })).toBeTruthy();
});

it("drops an alias from selection after an individual action removes it from the view", async () => {
  const items = ["one", "two"].map((id) => makeAlias(id, id));
  const mutated: Array<{ path: string; method?: string }> = [];
  const hidden = new Set<string>();
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (init?.method) {
      mutated.push({ path, method: init.method });
      hidden.add(path);
      return {};
    }
    return {
      items: items.filter((item) => !hidden.has("/aliases/" + item.id)),
      page: 1,
      totalPages: 1,
    };
  });
  renderPage(<AliasesPage />);
  for (const id of ["one", "two"])
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Select " + id + "@example.test" }),
    );
  fireEvent.click(screen.getAllByRole("button", { name: "Disable" })[0]!);
  await waitFor(() =>
    expect(screen.queryByRole("checkbox", { name: "Select one@example.test" })).toBeNull(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Bulk Delete" }));
  await waitFor(() => expect(screen.queryByText(/selected/)).toBeNull());
  expect(mutated).toEqual([
    { path: "/aliases/one", method: "PATCH" },
    { path: "/aliases/two", method: "DELETE" },
  ]);
});

it.each([
  ["Plain message", "Plain message"],
  [null, "No readable body"],
] as const)(
  "shows the text fallback for %j without image controls or attachments",
  async (text, expected) => {
    const item = { ...makeFailedItem("plain"), headerFrom: null, subject: null, status: "read" };
    vi.mocked(api).mockImplementation(async (path) =>
      path === "/failed-inbox/plain"
        ? {
            ...item,
            body: { html: null, text, hasExternalImages: false, attachments: [], headers: [] },
          }
        : { items: [item], page: 1, totalPages: 1 },
    );
    renderPage(
      <Routes>
        <Route path="/" element={<FailedInboxPage />} />
        <Route path="/failed-inbox/:id?" element={<FailedInboxPage />} />
      </Routes>,
    );
    fireEvent.click(await screen.findByText(item.rcptTo));
    expect(await screen.findByText(expected)).toBeTruthy();
    expect(screen.queryByLabelText("Load external images")).toBeNull();
    expect(screen.queryByLabelText("Attachments")).toBeNull();
    expect(screen.queryByTitle("Sanitized email body")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByText(expected)).toBeNull());
  },
);

it("refreshes the unread failed inbox list after opening a message marks it read", async () => {
  const item = makeFailedItem("auto-read");
  let read = false;
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === "/failed-inbox/auto-read") {
      read = true;
      return {
        ...item,
        status: "read",
        body: { html: null, text: "Body", hasExternalImages: false, attachments: [], headers: [] },
      };
    }
    return { items: read ? [] : [item], page: 1, totalPages: 1 };
  });
  renderPage(
    <Routes>
      <Route path="/" element={<FailedInboxPage />} />
      <Route path="/failed-inbox/:id?" element={<FailedInboxPage />} />
    </Routes>,
  );
  fireEvent.click(await screen.findByText(item.rcptTo));
  expect(await screen.findByText("Body")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByText(item.rcptTo)).toBeNull());
});

it("keeps the newly selected site's numbering draft when an earlier save resolves", async () => {
  const siteA: NumberingSite = {
    siteKey: "alpha.example",
    aliasCount: 1,
    nextNumber: 2,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const siteB: NumberingSite = {
    siteKey: "beta.example",
    aliasCount: 1,
    nextNumber: 5,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  let resolvePatch!: (value: NumberingSite) => void;
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (init?.method === "PATCH") {
      return new Promise<NumberingSite>((resolve) => {
        resolvePatch = resolve;
      });
    }
    return { items: [siteA, siteB], page: 1, totalPages: 1 };
  });
  renderPage(<NumberingPage />);
  const input = (await screen.findByLabelText("Next generated number")) as HTMLInputElement;
  await waitFor(() => expect(input.value).toBe("2"));
  fireEvent.change(input, { target: { value: "100" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  fireEvent.click(screen.getByRole("button", { name: /beta\.example/ }));
  expect(input.value).toBe("5");
  await act(async () => {
    resolvePatch({ ...siteA, nextNumber: 100 });
  });
  expect(input.value).toBe("5");
});

it("drops unavailable destinations when editing an alias so a verified destination can be saved", async () => {
  const alias: Alias = {
    ...makeAlias("als_1", "shop"),
    destinationIds: ["gone"],
    destinations: [{ id: "gone", email: "gone@example.test", status: "unavailable" }],
  };
  let savedBody: Record<string, unknown> | undefined;
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path === "/settings") {
      return {
        domains: [
          {
            id: "dom_1",
            domain: "example.test",
            isDefault: true,
            verified: true,
            createdAt: "2026-01-01",
            updatedAt: "2026-01-01",
          },
        ],
        emailWorkerMetricsUrl: "",
        defaultDestinationId: "ok",
        catchAllDestinationIds: [],
        defaultGenerationMode: "site_random",
        defaultSiteRandomLength: 6,
        defaultRandomLength: 12,
        defaultIncrementalPrefix: false,
        blockedSenderAddresses: [],
        blockedSenderDomains: [],
        blockedSubjectPatterns: [],
        allBlockedSubjectPatterns: [],
        lastDestinationSyncAt: null,
        destinations: [
          { id: "gone", email: "gone@example.test", status: "unavailable" },
          { id: "ok", email: "ok@example.test", status: "verified" },
        ],
      };
    }
    if (path === "/aliases/als_1" && init?.method === "PATCH") {
      savedBody = JSON.parse(init.body as string) as Record<string, unknown>;
      return { ...alias, destinationIds: ["ok"] };
    }
    return { items: [alias], page: 1, totalPages: 1 };
  });
  renderPage(<AliasesPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
  const saveButton = (await screen.findByRole("button", {
    name: "Save changes",
  })) as HTMLButtonElement;
  expect(saveButton.disabled).toBe(true);
  fireEvent.click(await screen.findByRole("checkbox", { name: "ok@example.test" }));
  expect(saveButton.disabled).toBe(false);
  fireEvent.click(saveButton);
  await waitFor(() => expect(savedBody?.destinationIds).toEqual(["ok"]));
});

it("evicts the failed inbox detail cache when permanently deleting a message", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const item = makeFailedItem("evict");
  let deleted = false;
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path === "/failed-inbox/evict" && init?.method === "DELETE") {
      deleted = true;
      return undefined;
    }
    if (path === "/failed-inbox/evict") {
      if (deleted) throw new Error("Failed inbox item not found.");
      return {
        ...item,
        status: "read",
        body: {
          html: null,
          text: "Secret body",
          hasExternalImages: false,
          attachments: [],
          headers: [],
        },
      };
    }
    return { items: deleted ? [] : [item], page: 1, totalPages: 1 };
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 30_000 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/failed-inbox/evict"]}>
        <Routes>
          <Route path="/failed-inbox/:id?" element={<FailedInboxPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByText("Secret body")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByText("Secret body")).toBeNull());
  expect(queryClient.getQueryData(["failed-inbox-detail", "evict"])).toBeUndefined();
});

it("shows the detail error inside the failed message dialog instead of loading forever", async () => {
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === "/failed-inbox/missing") throw new Error("Failed inbox item not found.");
    return { items: [], page: 1, totalPages: 1 };
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/failed-inbox/missing"]}>
        <Routes>
          <Route path="/failed-inbox/:id?" element={<FailedInboxPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const dialog = screen.getByRole("dialog");
  expect(await within(dialog).findByText("Failed inbox item not found.")).toBeTruthy();
  expect(within(dialog).queryByText("Loading…")).toBeNull();
});

it("resets the numbering toast timer when saving again before the previous toast expires", async () => {
  const site: NumberingSite = {
    siteKey: "timer.example",
    aliasCount: 1,
    nextNumber: 2,
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  vi.mocked(api).mockImplementation(async (_path, init) => {
    if (init?.method === "PATCH") {
      const { nextNumber } = JSON.parse(init.body as string) as { nextNumber: number };
      return { ...site, nextNumber };
    }
    return { items: [site], page: 1, totalPages: 1 };
  });
  renderPage(<NumberingPage />);
  const input = (await screen.findByLabelText("Next generated number")) as HTMLInputElement;
  vi.useFakeTimers();
  try {
    fireEvent.change(input, { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("Next number for timer.example saved")).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText("Counter for timer.example reset to 1")).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByText("Counter for timer.example reset to 1")).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1300);
    });
    expect(screen.queryByText("Counter for timer.example reset to 1")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it("confirms before permanently deleting aliases", async () => {
  const deleted = { ...makeAlias("gone", "gone"), status: "deleted" as const };
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  vi.mocked(api).mockImplementation(async (_path, init) => {
    if (!init?.method) return { items: [deleted], page: 1, total: 1, totalPages: 1 };
    return {};
  });
  renderPage(<AliasesPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Deleted" }));
  const permanentCalls = () =>
    vi
      .mocked(api)
      .mock.calls.filter(
        ([path, init]) => init?.method === "DELETE" && path.endsWith("/permanent"),
      );
  fireEvent.click(await screen.findByRole("button", { name: "Permanently delete" }));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(permanentCalls()).toHaveLength(0);
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "Permanently delete" }));
  await waitFor(() => expect(permanentCalls()).toHaveLength(1));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select gone@example.test" }));
  confirm.mockReturnValue(false);
  fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
  expect(confirm).toHaveBeenCalledTimes(3);
  expect(permanentCalls()).toHaveLength(1);
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "Delete permanently" }));
  await waitFor(() => expect(permanentCalls()).toHaveLength(2));
});
