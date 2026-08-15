import { useCallback, useEffect, useState } from "react";
import { api } from "./api.js";

/** Fetch an API resource with loading state; `load` refetches on demand. */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>();
  const load = useCallback(async () => {
    if (path === null) return;
    setError(undefined);
    try {
      setData(await api<T>(path));
    } catch (value) {
      setError(value);
    }
  }, [path]);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, error, setData, setError, load };
}
