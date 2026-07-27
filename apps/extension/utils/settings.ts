export type ExtensionSettings = {
  apiEndpoint: string;
  clientId: string;
  clientSecret: string;
};

const SETTINGS_KEY = "maskly-settings";
const EMPTY_SETTINGS: ExtensionSettings = { apiEndpoint: "", clientId: "", clientSecret: "" };

export async function getSettings(): Promise<ExtensionSettings> {
  const stored = await browser.storage.local.get(SETTINGS_KEY);
  return (stored[SETTINGS_KEY] as ExtensionSettings | undefined) ?? EMPTY_SETTINGS;
}

export async function saveSettings(settings: ExtensionSettings): Promise<void> {
  await browser.storage.local.set({ [SETTINGS_KEY]: settings });
}
