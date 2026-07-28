import type { Alias } from "@maskly/shared";
import { Copy, ExternalLink, Plus, Settings, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { type ExtensionSettings, getSettings } from "../../utils/settings.js";
import "./style.css";

type Site = {
  siteKey: string;
  siteLabel: string;
  aliases: Alias[];
  defaults: { default_site_random_length: number; default_random_length: number };
};
function App() {
  const [url, setUrl] = useState("");
  const [site, setSite] = useState<Site | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  useEffect(() => {
    browser.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
      const currentUrl = tab?.url;
      if (!currentUrl?.startsWith("http")) {
        setError("Open a website to create an alias.");
        return;
      }
      setUrl(currentUrl);
      try {
        setSite(await browser.runtime.sendMessage({ type: "site", url: currentUrl }));
      } catch (value) {
        setError(value instanceof Error ? value.message : "Could not load this site.");
      }
    });
  }, []);
  async function create(mode: "site_random" | "random") {
    setBusy(true);
    setError("");
    try {
      const alias = await browser.runtime.sendMessage({
        type: "create",
        url,
        mode,
        length:
          mode === "random"
            ? site?.defaults.default_random_length
            : site?.defaults.default_site_random_length,
      });
      await navigator.clipboard.writeText(alias.fullAddress);
      setSite((current) =>
        current ? { ...current, aliases: [alias, ...current.aliases] } : current,
      );
    } catch (value) {
      setError(value instanceof Error ? value.message : "Could not create an alias.");
    } finally {
      setBusy(false);
    }
  }
  async function remove(alias: Alias) {
    if (!confirm(`Delete ${alias.fullAddress}? It can be restored from the Web app later.`)) return;
    setBusy(true);
    setError("");
    try {
      await browser.runtime.sendMessage({ type: "delete", id: alias.id });
      setSite((current) =>
        current
          ? { ...current, aliases: current.aliases.filter((item) => item.id !== alias.id) }
          : current,
      );
    } catch (value) {
      setError(value instanceof Error ? value.message : "Could not delete the alias.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main>
      <header>
        <div className="brand">
          <span>m</span>
          <strong>maskly</strong>
        </div>
        <button
          type="button"
          aria-label="Settings"
          title="Settings"
          onClick={() => setSettingsOpen(true)}
        >
          <Settings size={17} />
        </button>
      </header>
      {settingsOpen ? (
        <Options onClose={() => setSettingsOpen(false)} />
      ) : (
        <>
          <section className="site">
            <span>Current site</span>
            <strong>{site?.siteLabel ?? "Loading…"}</strong>
            <small>{site?.siteKey}</small>
          </section>
          {error ? <p className="error">{error}</p> : null}
          <div className="actions">
            <button type="button" disabled={busy || !site} onClick={() => create("site_random")}>
              <Plus size={16} />
              Site alias
            </button>
            <button type="button" disabled={busy || !site} onClick={() => create("random")}>
              <Plus size={16} />
              Random alias
            </button>
          </div>
          <section className="aliases">
            <h2>Active aliases</h2>
            {site?.aliases.length ? (
              site.aliases.map((alias) => (
                <div key={alias.id}>
                  <button
                    type="button"
                    className="address"
                    onClick={() => navigator.clipboard.writeText(alias.fullAddress)}
                  >
                    {alias.fullAddress}
                  </button>
                  <button
                    type="button"
                    aria-label="Copy alias"
                    title="Copy alias"
                    onClick={() => navigator.clipboard.writeText(alias.fullAddress)}
                  >
                    <Copy size={15} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${alias.fullAddress}`}
                    title={`Delete ${alias.fullAddress}`}
                    disabled={busy}
                    onClick={() => remove(alias)}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              ))
            ) : (
              <p>No active aliases for this site.</p>
            )}
          </section>
          <button
            type="button"
            className="open"
            onClick={() => {
              browser.runtime
                .sendMessage({ type: "get-settings" })
                .then((settings: ExtensionSettings) =>
                  browser.tabs.create({ url: settings.apiEndpoint.replace(/\/api$/, "") }),
                );
            }}
          >
            <ExternalLink size={15} />
            Open maskly
          </button>
        </>
      )}
    </main>
  );
}
function Options({ onClose }: { onClose: () => void }) {
  const [settings, setSettings] = useState<ExtensionSettings>({
    apiEndpoint: "",
    clientId: "",
    clientSecret: "",
  });
  useEffect(() => {
    getSettings().then(setSettings);
  }, []);
  async function save() {
    try {
      const origin = new URL(settings.apiEndpoint).origin;
      const granted = await browser.permissions.request({ origins: [`${origin}/*`] });
      if (!granted) return;
      await browser.runtime.sendMessage({ type: "save-settings", settings });
      onClose();
    } catch {
      return;
    }
  }
  return (
    <section className="options">
      <h2>Connection</h2>
      <label>
        API endpoint
        <input
          value={settings.apiEndpoint}
          onChange={(e) => setSettings({ ...settings, apiEndpoint: e.target.value })}
          placeholder="https://maskly.example.com/api"
        />
      </label>
      <label>
        Access client ID
        <input
          value={settings.clientId}
          onChange={(e) => setSettings({ ...settings, clientId: e.target.value })}
        />
      </label>
      <label>
        Access client secret
        <input
          type="password"
          value={settings.clientSecret}
          onChange={(e) => setSettings({ ...settings, clientSecret: e.target.value })}
        />
      </label>
      <footer>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="primary" onClick={save}>
          Save
        </button>
      </footer>
    </section>
  );
}

createRoot(document.getElementById("root") as HTMLElement).render(<App />);
