import type { ApiResponse } from "@maskly/shared";

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body) headers.set("Content-Type", "application/json");
  const response = await fetch(`/api${path}`, { ...init, headers });
  if (response.status === 204) return undefined as T;
  const payload = (await response.json()) as ApiResponse<T>;
  if (!response.ok || payload.error || payload.data === null) {
    throw new Error(payload.error?.message ?? "Request failed.");
  }
  return payload.data;
}

function downloadFilename(disposition: string | null): string {
  const encoded = disposition?.match(/filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded.trim());
    } catch {
      // Fall back to the ASCII filename parameter when percent-encoding is invalid.
    }
  }
  return disposition?.match(/filename="([^"]+)"/)?.[1] ?? "download";
}

export async function download(path: string): Promise<void> {
  const response = await fetch(path);
  if (!response.ok) {
    const payload = (await response.json()) as ApiResponse<never>;
    throw new Error(payload.error?.message ?? "Download failed.");
  }
  const filename = downloadFilename(response.headers.get("Content-Disposition"));
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function query(values: Record<string, string | number | null | undefined>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values))
    if (value !== null && value !== undefined && value !== "") params.set(key, String(value));
  const text = params.toString();
  return text ? `?${text}` : "";
}
