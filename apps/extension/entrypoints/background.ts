import type { Alias } from "@maskly/shared";
import { type ExtensionSettings, getSettings, saveSettings } from "../utils/settings.js";

export type ExtensionSite = {
  siteKey: string;
  siteLabel: string;
  aliases: Alias[];
  defaults: { default_site_random_length: number; default_random_length: number };
  defaultIncrementalPrefix: boolean;
  nextNumber: number;
  domains: string[];
};

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message: { type: string; [key: string]: unknown }) =>
    handle(message),
  );
});

export async function handle(message: { type: string; [key: string]: unknown }) {
  if (message.type === "get-settings") return getSettings();
  if (message.type === "save-settings") {
    await saveSettings(message.settings as ExtensionSettings);
    return true;
  }
  if (message.type === "site")
    return request<ExtensionSite>(`/extension/site?url=${encodeURIComponent(String(message.url))}`);
  if (message.type === "create")
    return request<Alias>("/extension/aliases", {
      method: "POST",
      body: JSON.stringify({
        siteUrl: message.url,
        generationMode: message.mode,
        randomLength: message.length,
        domain: message.domain,
        incrementalPrefix: message.incrementalPrefix,
      }),
    });
  if (message.type === "edit")
    return request<Alias>(`/extension/aliases/${encodeURIComponent(String(message.id))}`, {
      method: "PATCH",
      body: JSON.stringify({
        localPart: message.localPart,
        label: message.label,
        note: message.note,
      }),
    });
  if (message.type === "delete")
    return request<void>(`/extension/aliases/${encodeURIComponent(String(message.id))}`, {
      method: "DELETE",
    });
  throw new Error("Unknown extension request.");
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const settings = await getSettings();
  if (!settings.apiEndpoint || !settings.clientId || !settings.clientSecret)
    throw new Error("Configure the API endpoint and Access service token first.");
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json");
  headers.set("CF-Access-Client-Id", settings.clientId);
  headers.set("CF-Access-Client-Secret", settings.clientSecret);
  const response = await fetch(`${settings.apiEndpoint.replace(/\/$/, "")}${path}`, {
    ...init,
    headers,
  });
  if (response.status === 204) return undefined as T;
  const payload = (await response.json()) as { data: T | null; error: { message: string } | null };
  if (!response.ok || !payload.data)
    throw new Error(payload.error?.message ?? "maskly request failed.");
  return payload.data;
}
