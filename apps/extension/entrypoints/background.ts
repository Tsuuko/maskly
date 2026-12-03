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

export type ExtensionMessage =
  | { type: "get-settings" }
  | { type: "save-settings"; settings: ExtensionSettings }
  | { type: "site"; url: string }
  | {
      type: "create";
      url: string;
      mode: "site_random" | "random";
      domain?: string;
      incrementalPrefix?: boolean;
      length?: number;
    }
  | { type: "edit"; id: string; localPart: string; label: string | null; note: string | null }
  | { type: "delete"; id: string };

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message: ExtensionMessage) => handle(message));
});

export async function handle(message: ExtensionMessage) {
  switch (message.type) {
    case "get-settings":
      return getSettings();
    case "save-settings":
      await saveSettings(message.settings);
      return true;
    case "site":
      return request<ExtensionSite>(`/extension/site?url=${encodeURIComponent(message.url)}`);
    case "create":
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
    case "edit":
      return request<Alias>(`/extension/aliases/${encodeURIComponent(message.id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          localPart: message.localPart,
          label: message.label,
          note: message.note,
        }),
      });
    case "delete":
      return request<void>(`/extension/aliases/${encodeURIComponent(message.id)}`, {
        method: "DELETE",
      });
    default:
      // Runtime guard for messages a stale popup may still send; the union
      // above makes unknown types impossible at compile time.
      throw new Error("Unknown extension request.");
  }
}

const ACCESS_REJECTED =
  "Cloudflare Access rejected the request. Check the service token and that the Access application has a Service Auth policy for it.";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const settings = await getSettings();
  if (!settings.apiEndpoint || !settings.clientId || !settings.clientSecret)
    throw new Error("Configure the API endpoint and Access service token first.");
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json");
  headers.set("CF-Access-Client-Id", settings.clientId);
  headers.set("CF-Access-Client-Secret", settings.clientSecret);
  let response: Response;
  try {
    // Omit cookies so a browser Access session never stands in for the service token,
    // and stop at redirects so an Access login redirect is reported instead of a CORS failure.
    response = await fetch(`${settings.apiEndpoint.replace(/\/$/, "")}${path}`, {
      ...init,
      headers,
      credentials: "omit",
      redirect: "manual",
    });
  } catch {
    throw new Error("Could not reach the maskly API. Check the API endpoint.");
  }
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400))
    throw new Error(ACCESS_REJECTED);
  if (response.status === 204) return undefined as T;
  let payload: { data: T | null; error: { message: string } | null };
  try {
    payload = (await response.json()) as typeof payload;
  } catch {
    throw new Error(
      response.status === 401 || response.status === 403
        ? ACCESS_REJECTED
        : `maskly request failed (HTTP ${response.status}).`,
    );
  }
  if (!response.ok || !payload.data)
    throw new Error(payload.error?.message ?? "maskly request failed.");
  return payload.data;
}
