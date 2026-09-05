import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api.js";

/** Fetch an API resource with loading state; `load` refetches on demand. */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>();
  const activePath = useRef<string | null>(null);
  const pending = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    if (path === null || path !== activePath.current) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setError(undefined);
    try {
      const result = await api<T>(path, { signal: controller.signal });
      if (!controller.signal.aborted) setData(result);
    } catch (value) {
      if (!controller.signal.aborted) setError(value);
    }
  }, [path]);
  useEffect(() => {
    activePath.current = path;
    setData(null);
    setError(undefined);
    void load();
    return () => {
      activePath.current = null;
      pending.current?.abort();
    };
  }, [path, load]);
  return { data, error, setData, setError, load };
}
