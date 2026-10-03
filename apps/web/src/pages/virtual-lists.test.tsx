import type { Alias, FailedInboxItem, NumberingSite } from "@maskly/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api.js";
import { AliasesPage } from "./aliases.js";
import { FailedInboxPage } from "./failed-inbox.js";
import { NumberingPage } from "./numbering.js";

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
