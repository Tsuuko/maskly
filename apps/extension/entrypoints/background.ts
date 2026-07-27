import type { Alias } from "@maskly/shared";

export type ExtensionSettings = { apiEndpoint: string; clientId: string; clientSecret: string };
const SETTINGS_KEY = "maskly-settings";
const EMPTY_SETTINGS: ExtensionSettings = { apiEndpoint: "", clientId: "", clientSecret: "" };

export async function getSettings(): Promise<ExtensionSettings> {
  const stored = await browser.storage.local.get(SETTINGS_KEY);
  return (stored[SETTINGS_KEY] as ExtensionSettings | undefined) ?? EMPTY_SETTINGS;
}

export async function saveSettings(settings: ExtensionSettings): Promise<void> {
  await browser.storage.local.set({ [SETTINGS_KEY]: settings });
}

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message: { type: string; [key: string]: unknown }) =>
    handle(message),
  );
});

async function handle(message: { type: string; [key: string]: unknown }) {
  if (message.type === "get-settings") return getSettings();
  if (message.type === "save-settings") {
    await saveSettings(message.settings as ExtensionSettings);
    return true;
  }
  if (message.type === "site")
    return request<{
      siteKey: string;
      siteLabel: string;
      aliases: Alias[];
      defaults: { default_site_random_length: number; default_random_length: number };
    }>(`/extension/site?url=${encodeURIComponent(String(message.url))}`);
  if (message.type === "create")
    return request<Alias>("/extension/aliases", {
      method: "POST",
      body: JSON.stringify({
        siteUrl: message.url,
        generationMode: message.mode,
        randomLength: message.length,
      }),
    });
  throw new Error("Unknown extension request.");
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const settings = await getSettings();
  if (!settings.apiEndpoint || !settings.clientId || !settings.clientSecret)
    throw new Error("Configure the API endpoint and Access service token first.");
  const response = await fetch(`${settings.apiEndpoint.replace(/\/$/, "")}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "CF-Access-Client-Id": settings.clientId,
      "CF-Access-Client-Secret": settings.clientSecret,
      ...init?.headers,
    },
  });
  const payload = (await response.json()) as { data: T | null; error: { message: string } | null };
  if (!response.ok || !payload.data)
    throw new Error(payload.error?.message ?? "maskly request failed.");
  return payload.data;
}
