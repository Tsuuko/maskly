import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "./api.js";
import { useApi } from "./use-api.js";

vi.mock("./api.js", () => ({ api: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("ignores stale results and cancels old requests when the path changes", async () => {
  const first = Promise.withResolvers<string>();
  const second = Promise.withResolvers<string>();
  vi.mocked(api).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const { result, rerender } = renderHook(({ path }) => useApi<string>(path), {
    initialProps: { path: "/aliases?q=old" as string | null },
  });
  const staleLoad = result.current.load;
  const oldSignal = vi.mocked(api).mock.calls[0]?.[1]?.signal;
  rerender({ path: "/aliases?q=new" });
  expect(oldSignal?.aborted).toBe(true);
  await act(async () => {
    second.resolve("new");
  });
  await act(async () => {
    first.resolve("old");
  });
  expect(result.current.data).toBe("new");
  await act(async () => {
    await staleLoad();
  });
  expect(api).toHaveBeenCalledTimes(2);
  rerender({ path: null });
  expect(result.current.data).toBeNull();
});

it("ignores stale errors during overlapping reloads and after unmount", async () => {
  const first = Promise.withResolvers<string>();
  const second = Promise.withResolvers<string>();
  vi.mocked(api).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const { result, unmount } = renderHook(() => useApi<string>("/failed-inbox/f"));
  let reload: Promise<void>;
  act(() => {
    reload = result.current.load();
  });
  await act(async () => {
    first.reject(new Error("stale failure"));
  });
  expect(result.current.error).toBeUndefined();
  const signal = vi.mocked(api).mock.calls[1]?.[1]?.signal;
  unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    second.resolve("closed message");
    await reload;
  });
  expect(result.current.data).toBeNull();
});
