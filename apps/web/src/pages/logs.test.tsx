import type { ReceiveLog } from "@maskly/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api.js";
import { LogsPage } from "./logs.js";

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
    const virtualItems = Array.from({ length: count }, (_, index) => ({
      index,
      key: getItemKey(index),
      start: index * 84,
      size: 84,
      end: (index + 1) * 84,
    }));
    return {
      getVirtualItems: () => virtualItems,
      getTotalSize: () => count * 84,
      measureElement: () => undefined,
      measure: () => undefined,
    };
  },
}));

function makeLog(id: string, overrides: Partial<ReceiveLog> = {}): ReceiveLog {
  return {
    id,
    receivedAt: "2026-08-29T00:00:00.000Z",
    aliasId: null,
    rcptTo: `${id}@example.test`,
    aliasStatus: "unregistered",
    currentAliasStatus: null,
    routeType: "catch_all",
    result: "catch_all_forwarded",
    mailFrom: "sender@example.test",
    headerFrom: "sender@example.test",
    subject: `Subject ${id}`,
    messageId: null,
    rawSize: 1,
    deliveryResults: [
      {
        destinationId: "dst_1",
        email: "destination@example.test",
        result: "forwarded",
        errorCode: null,
        errorMessage: null,
      },
    ],
    errorReason: null,
    ...overrides,
  };
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <LogsPage />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("renders an accessible table, expands details, and loads the next page", async () => {
  const first = makeLog("log_first");
  const second = makeLog("log_second");
  vi.mocked(api).mockImplementation(async (path) => {
    const url = new URL(path, "https://maskly.test");
    return url.searchParams.has("cursor")
      ? { items: [second], nextCursor: null }
      : { items: [first], nextCursor: "next" };
  });

  renderPage();

  expect(await screen.findByRole("table", { name: "Receive logs" })).toBeTruthy();
  expect(await screen.findByText(first.rcptTo)).toBeTruthy();
  expect(screen.getAllByRole("row")).not.toHaveLength(0);

  fireEvent.click(screen.getAllByRole("button", { name: "Toggle delivery details" })[0]!);
  expect(await screen.findByText("destination@example.test")).toBeTruthy();
  await waitFor(() => expect(screen.getByText(second.rcptTo)).toBeTruthy());
});

it("can retry a failed next-page request", async () => {
  const first = makeLog("log_first");
  const second = makeLog("log_second");
  let nextPageAttempts = 0;
  vi.mocked(api).mockImplementation(async (path) => {
    const url = new URL(path, "https://maskly.test");
    if (!url.searchParams.has("cursor")) return { items: [first], nextCursor: "next" };
    nextPageAttempts += 1;
    if (nextPageAttempts === 1) throw new Error("Could not load next page.");
    return { items: [second], nextCursor: null };
  });

  renderPage();

  expect(await screen.findByText("Could not load next page.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry loading more" }));
  expect(await screen.findByText(second.rcptTo)).toBeTruthy();
  expect(nextPageAttempts).toBe(2);
});

it("invalidates aliases cache when blocking an unregistered recipient from logs", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const entry = makeLog("log_block");
  vi.mocked(api).mockImplementation(async (path, init) => {
    if (path === "/logs/blocked-recipient" && init?.method === "POST") return { id: "als_blocked" };
    return { items: [entry], nextCursor: null };
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  render(
    <QueryClientProvider client={queryClient}>
      <LogsPage />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Block recipient" }));
  await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["aliases"] }));
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["receive-logs"] });
});
