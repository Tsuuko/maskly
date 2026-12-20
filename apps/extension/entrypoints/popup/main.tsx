import { type Alias } from "@maskly/shared";
import { normalizeLocalPart, validateLocalPart } from "@maskly/shared/runtime";
import { Copy, ExternalLink, Pencil, Plus, Settings, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { type ExtensionSettings, getSettings } from "../../utils/settings.js";
import type { ExtensionSite } from "../background.js";
import "./style.css";

type Site = ExtensionSite;
type AliasDraft = { localPart: string; label: string; note: string };

function getExtensionVersion(): string {
  try {
    return browser.runtime.getManifest().version;
  } catch {
    return "";
  }
}

export function App() {
  const version = getExtensionVersion();
  const [url, setUrl] = useState("");
  const [site, setSite] = useState<Site | null>(null);
  const [domain, setDomain] = useState("");
  const [useNextNumber, setUseNextNumber] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsRevision, setSettingsRevision] = useState(0);
  const [editingAliasId, setEditingAliasId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<AliasDraft | null>(null);
  const [editError, setEditError] = useState("");
  useEffect(() => {
    let ignore = false;
    void browser.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
      if (ignore) return;
      const currentUrl = tab?.url;
      if (!currentUrl?.startsWith("http")) {
        setError("Open a website to create an alias.");
        return;
      }
      setUrl(currentUrl);
      try {
        const loaded = await browser.runtime.sendMessage({ type: "site", url: currentUrl });
        if (ignore) return;
        setSite(loaded);
        setDomain(loaded.domains[0] ?? "");
        setUseNextNumber(loaded.defaultIncrementalPrefix);
        setError("");
      } catch (value) {
        if (ignore) return;
        setError(value instanceof Error ? value.message : "Could not load this site.");
      }
    });
    return () => {
      ignore = true;
    };
  }, [settingsRevision]);
  async function create(mode: "site_random" | "random") {
    setBusy(true);
    setError("");
    try {
      const alias = await browser.runtime.sendMessage({
        type: "create",
        url,
        mode,
        domain: domain || undefined,
        incrementalPrefix: useNextNumber,
        length:
          mode === "random"
            ? site?.defaults.default_random_length
            : site?.defaults.default_site_random_length,
      });
      setSite((current) =>
        current
          ? {
              ...current,
              aliases: [alias, ...current.aliases],
              nextNumber:
                mode === "site_random" && useNextNumber
                  ? current.nextNumber + 1
                  : current.nextNumber,
            }
          : current,
      );
      try {
        await navigator.clipboard.writeText(alias.fullAddress);
      } catch {
        setError("Alias created, but could not copy the address. Copy it from the list.");
      }
    } catch (value) {
      setError(value instanceof Error ? value.message : "Could not create an alias.");
    } finally {
      setBusy(false);
    }
  }
  async function copy(address: string) {
    try {
      await navigator.clipboard.writeText(address);
      setError("");
    } catch {
      setError("Could not copy the address.");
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
  function startEditing(alias: Alias) {
    setEditingAliasId(alias.id);
    setEditDraft({
      localPart: alias.localPart,
      label: alias.label ?? "",
      note: alias.note ?? "",
    });
    setEditError("");
  }
  function cancelEditing() {
    setEditingAliasId(null);
    setEditDraft(null);
    setEditError("");
  }
  async function saveEditing(alias: Alias) {
    if (!site || !editDraft || busy) return;
    const localPart = normalizeLocalPart(editDraft.localPart);
    const validationError = validateLocalPart(localPart);
    if (validationError) {
      setEditError(validationError);
      return;
    }
    if (
      site.aliases.some(
        (item) =>
          item.id !== alias.id && item.localPart === localPart && item.domain === alias.domain,
      )
    ) {
      setEditError("That address is already in use.");
      return;
    }
    setEditError("");
    setBusy(true);
    try {
      const updated = await browser.runtime.sendMessage({
        type: "edit",
        id: alias.id,
        localPart,
        label: editDraft.label.trim() || null,
        note: editDraft.note.trim() || null,
      });
      setSite((current) =>
        current
          ? {
              ...current,
              aliases: current.aliases.map((item) => (item.id === alias.id ? updated : item)),
            }
          : current,
      );
      cancelEditing();
    } catch (value) {
      setEditError(value instanceof Error ? value.message : "Could not update the alias.");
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
          {version ? <small className="version">v{version}</small> : null}
        </div>
        <button
          type="button"
          aria-label="Settings"
          title="Settings"
          disabled={busy}
          onClick={() => setSettingsOpen(true)}
        >
          <Settings size={17} />
        </button>
      </header>
      {settingsOpen ? (
        <Options
          onClose={() => setSettingsOpen(false)}
          onSaved={() => {
            setSettingsOpen(false);
            setSite(null);
            setDomain("");
            setUseNextNumber(false);
            setError("");
            cancelEditing();
            setSettingsRevision((revision) => revision + 1);
          }}
        />
      ) : (
        <>
          <section className="site">
            <span>Current site</span>
            <strong>{site?.siteLabel ?? "Loading…"}</strong>
            <small>{site?.siteKey}</small>
            {site ? (
              <div className="next-number">
                <span>Next</span>
                <strong>#{site.nextNumber}</strong>
              </div>
            ) : null}
          </section>
          <div className="domain-row">
            {site?.domains.length ? (
              <label className="domain">
                <span>Domain</span>
                <select value={domain} onChange={(event) => setDomain(event.target.value)}>
                  {site.domains.map((item) => (
                    <option key={item} value={item}>
                      @{item}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label className="increment">
              <input
                type="checkbox"
                checked={useNextNumber}
                onChange={(event) => setUseNextNumber(event.target.checked)}
              />
              Next number
            </label>
          </div>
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
                <div key={alias.id} className="alias-row">
                  {editingAliasId === alias.id && editDraft ? (
                    <AliasEditor
                      alias={alias}
                      draft={editDraft}
                      busy={busy}
                      error={editError}
                      onChange={setEditDraft}
                      onCancel={cancelEditing}
                      onSave={() => saveEditing(alias)}
                    />
                  ) : (
                    <>
                      <div className="alias-copy">
                        <button
                          type="button"
                          className="address"
                          onClick={() => void copy(alias.fullAddress)}
                        >
                          {alias.fullAddress}
                        </button>
                        {alias.label ? <small>{alias.label}</small> : null}
                        {alias.note ? <small>{alias.note}</small> : null}
                      </div>
                      <div className="alias-actions">
                        <button
                          type="button"
                          aria-label="Copy alias"
                          title="Copy alias"
                          onClick={() => void copy(alias.fullAddress)}
                        >
                          <Copy size={15} />
                        </button>
                        <button
                          type="button"
                          aria-label="Edit alias"
                          title="Edit alias"
                          disabled={busy}
                          onClick={() => startEditing(alias)}
                        >
                          <Pencil size={15} />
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
                    </>
                  )}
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
              void browser.runtime
                .sendMessage({ type: "get-settings" })
                .then((settings: ExtensionSettings) => {
                  const target = settings.apiEndpoint.trim().replace(/\/api\/?$/, "");
                  if (!target) {
                    setError("Configure the API endpoint first.");
                    return;
                  }
                  return browser.tabs.create({ url: target });
                });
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

function AliasEditor({
  alias,
  draft,
  busy,
  error,
  onChange,
  onCancel,
  onSave,
}: {
  alias: Alias;
  draft: AliasDraft;
  busy: boolean;
  error: string;
  onChange: (draft: AliasDraft) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const domain = alias.fullAddress.slice(alias.localPart.length + 1);
  return (
    <div className="alias-editor">
      <label>
        Address
        <span className="address-input">
          <input
            disabled={busy}
            value={draft.localPart}
            onChange={(event) => onChange({ ...draft, localPart: event.target.value })}
          />
          <small>@{domain}</small>
        </span>
      </label>
      <label>
        Label
        <input
          disabled={busy}
          value={draft.label}
          onChange={(event) => onChange({ ...draft, label: event.target.value })}
        />
      </label>
      <label>
        Note
        <textarea
          rows={3}
          disabled={busy}
          value={draft.note}
          onChange={(event) => onChange({ ...draft, note: event.target.value })}
        />
      </label>
      {error ? <p className="error">{error}</p> : null}
      <div className="edit-actions">
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="primary" disabled={busy} onClick={onSave}>
          Save
        </button>
      </div>
    </div>
  );
}

function Options({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [settings, setSettings] = useState<ExtensionSettings>({
    apiEndpoint: "",
    clientId: "",
    clientSecret: "",
  });
  const [error, setError] = useState("");
  useEffect(() => {
    void getSettings().then(setSettings);
  }, []);
  async function save() {
    setError("");
    let origin: string;
    try {
      const url = new URL(settings.apiEndpoint);
      const localHttp =
        url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
      if (url.protocol !== "https:" && !localHttp) {
        throw new Error("Invalid protocol");
      }
      origin = url.origin;
    } catch {
      setError("Enter a valid HTTPS API endpoint URL (http is only allowed for localhost).");
      return;
    }
    try {
      const granted = await browser.permissions.request({ origins: [`${origin}/*`] });
      if (!granted) {
        setError("Host permission is required for this API endpoint.");
        return;
      }
      await browser.runtime.sendMessage({ type: "save-settings", settings });
      onSaved();
    } catch (value) {
      setError(value instanceof Error ? value.message : "Could not save settings.");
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
      {error ? <p className="error">{error}</p> : null}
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
