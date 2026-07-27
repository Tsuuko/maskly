import type { ApiResponse } from "@maskly/shared";

export class ClientError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), ...init?.headers },
  });
  if (response.status === 204) return undefined as T;
  const payload = (await response.json()) as ApiResponse<T>;
  if (!response.ok || payload.error || payload.data === null) {
    throw new ClientError(
      payload.error?.code ?? "REQUEST_FAILED",
      payload.error?.message ?? "Request failed.",
    );
  }
  return payload.data;
}

export async function download(path: string): Promise<void> {
  const response = await fetch(path);
  if (!response.ok) {
    const payload = (await response.json()) as ApiResponse<never>;
    throw new ClientError(
      payload.error?.code ?? "DOWNLOAD_FAILED",
      payload.error?.message ?? "Download failed.",
    );
  }
  const disposition = response.headers.get("Content-Disposition");
  const filename = disposition?.match(/filename="([^"]+)"/)?.[1] ?? "download";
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
