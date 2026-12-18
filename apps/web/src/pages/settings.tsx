import type { GenerationMode, Settings } from "@maskly/shared";
import { AlertTriangle, Check, RefreshCw, Save, Star, Trash2 } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api.js";
import { useEffect, useState } from "react";
import { Badge, ErrorNotice, Field, formatDate, IconButton, Loading } from "../components.js";
export function SettingsPage() {
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: ({ signal }) => api<Settings>("/settings", { signal }),
  });
  const [formSettings, setFormSettings] = useState<Settings | null>(null);
  useEffect(() => {
    const latest = settingsQuery.data;
    if (!latest) return;
    setFormSettings((current) =>
      current
        ? {
            ...latest,
            defaultGenerationMode: current.defaultGenerationMode,
            defaultSiteRandomLength: current.defaultSiteRandomLength,
            defaultRandomLength: current.defaultRandomLength,
            defaultIncrementalPrefix: current.defaultIncrementalPrefix,
            defaultDestinationId: current.defaultDestinationId,
            catchAllDestinationIds: current.catchAllDestinationIds,
          }
        : latest,
    );
  }, [settingsQuery.data]);
  const settings = formSettings;
  const [actionError, setActionError] = useState<unknown>();
  const error = settingsQuery.error ?? actionError;
  const setError = setActionError;
  const setSettings = (next: Settings) => setFormSettings(next);
  const load = async () => {
    await queryClient.invalidateQueries({ queryKey: ["settings"] });
  };
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [newDomain, setNewDomain] = useState("");
  async function withBusy(fn: () => Promise<void>) {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch (value) {
      setError(value);
    } finally {
      setBusy(false);
    }
  }
  function sync() {
    void withBusy(async () => {
      setSaved(false);
      await api("/destinations/sync", { method: "POST" });
      await load();
    });
  }
  function addDomain() {
    if (!newDomain.trim()) return;
    void withBusy(async () => {
      await api("/domains", { method: "POST", body: JSON.stringify({ domain: newDomain }) });
      setNewDomain("");
      await load();
    });
  }
  function removeDomain(id: string) {
    if (!confirm("Remove this domain? Existing aliases keep their addresses.")) return;
    void withBusy(async () => {
      await api(`/domains/${id}`, { method: "DELETE" });
      await load();
    });
  }
  function setDefaultDomain(id: string) {
    void withBusy(async () => {
      await api(`/domains/${id}`, { method: "PATCH", body: JSON.stringify({ isDefault: true }) });
      await load();
    });
  }
  function syncDomains() {
    void withBusy(async () => {
      await api("/domains/sync", { method: "POST" });
      await load();
    });
  }
  function save(event: React.FormEvent) {
    event.preventDefault();
    if (!settings) return;
    void withBusy(async () => {
      const sanitizedSettings = {
        defaultGenerationMode: settings.defaultGenerationMode,
        defaultSiteRandomLength: settings.defaultSiteRandomLength,
        defaultRandomLength: settings.defaultRandomLength,
        defaultIncrementalPrefix: settings.defaultIncrementalPrefix,
        defaultDestinationId: settings.destinations.some(
          (destination) =>
            destination.id === settings.defaultDestinationId && destination.status === "verified",
        )
          ? settings.defaultDestinationId
          : null,
        catchAllDestinationIds: settings.catchAllDestinationIds.filter((id) =>
          settings.destinations.some(
            (destination) => destination.id === id && destination.status === "verified",
          ),
        ),
      };
      await api("/settings", {
        method: "PATCH",
        body: JSON.stringify(sanitizedSettings),
      });
      setFormSettings((current) => (current ? { ...current, ...sanitizedSettings } : current));
      await load();
      setSaved(true);
    });
  }
  if (!settings)
    return (
      <section className="page">
        <Loading />
        {error ? <ErrorNotice error={error} /> : null}
      </section>
    );
  return (
    <section className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Routing configuration</p>
          <h1>Settings</h1>
        </div>
      </header>
      <form className="settings-layout" onSubmit={save}>
        <section className="settings-section">
          <div className="section-heading">
            <div>
              <h2>Email domains</h2>
              <p>
                Each domain needs its Cloudflare Email Routing catch-all pointed at the email
                worker.
              </p>
            </div>
            <button
              type="button"
              className="button secondary"
              disabled={busy}
              onClick={syncDomains}
            >
              <RefreshCw className={busy ? "spin" : ""} size={17} />
              Sync from Cloudflare
            </button>
          </div>
          <div className="destination-list">
            {settings.domains.map((domain) => (
              <div key={domain.id}>
                <span>
                  <strong>{domain.domain}</strong>
                  {!domain.verified ? (
                    <span
                      className="domain-warning"
                      role="img"
                      aria-label="Catch-all is not pointing at the email worker"
                    >
                      <AlertTriangle size={15} />
                    </span>
                  ) : null}
                </span>
                <span>
                  {domain.isDefault ? (
                    <Badge tone="success">default</Badge>
                  ) : (
                    <IconButton label="Set as default" onClick={() => setDefaultDomain(domain.id)}>
                      <Star size={15} />
                    </IconButton>
                  )}
                  {settings.domains.length > 1 ? (
                    <IconButton label="Remove domain" onClick={() => removeDomain(domain.id)}>
                      <Trash2 size={15} />
                    </IconButton>
                  ) : null}
                </span>
              </div>
            ))}
          </div>
          <div className="inline-form">
            <input
              type="text"
              value={newDomain}
              onChange={(event) => setNewDomain(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addDomain();
                }
              }}
              placeholder="additional.example.com"
              aria-label="New domain"
            />
            <button
              type="button"
              className="button secondary"
              disabled={busy}
              onClick={() => addDomain()}
            >
              Add domain
            </button>
          </div>
        </section>
        <section className="settings-section">
          <div className="section-heading">
            <div>
              <h2>Destinations</h2>
              <p>Verified addresses are managed in Cloudflare Email Routing.</p>
            </div>
            <button type="button" className="button secondary" disabled={busy} onClick={sync}>
              <RefreshCw className={busy ? "spin" : ""} size={17} />
              Sync from Cloudflare
            </button>
          </div>
          <p className="muted">Last synced {formatDate(settings.lastDestinationSyncAt)}</p>
          <div className="destination-list">
            {settings.destinations.map((destination) => (
              <div key={destination.id}>
                <strong>{destination.email}</strong>
                <Badge
                  tone={
                    destination.status === "verified"
                      ? "success"
                      : destination.status === "pending"
                        ? "warning"
                        : "danger"
                  }
                >
                  {destination.status}
                </Badge>
              </div>
            ))}
          </div>
        </section>
        <section className="settings-section">
          <div className="section-heading">
            <div>
              <h2>Forwarding defaults</h2>
              <p>Used by new aliases, the extension, and unregistered recipients.</p>
            </div>
          </div>
          <div className="form-grid">
            <Field label="Default destination">
              <select
                value={settings.defaultDestinationId ?? ""}
                onChange={(event) =>
                  setSettings({ ...settings, defaultDestinationId: event.target.value || null })
                }
              >
                <option value="">Not configured</option>
                {settings.destinations
                  .filter((d) => d.status === "verified" || d.id === settings.defaultDestinationId)
                  .map((destination) => (
                    <option key={destination.id} value={destination.id}>
                      {destination.email}
                      {destination.status !== "verified" ? ` (${destination.status})` : ""}
                    </option>
                  ))}
              </select>
            </Field>
            <Field group label="Catch-all destinations">
              <div className="check-list">
                {settings.destinations
                  .filter(
                    (d) =>
                      d.status === "verified" || settings.catchAllDestinationIds.includes(d.id),
                  )
                  .map((destination) => (
                    <label key={destination.id}>
                      <input
                        type="checkbox"
                        checked={settings.catchAllDestinationIds.includes(destination.id)}
                        onChange={(event) =>
                          setSettings({
                            ...settings,
                            catchAllDestinationIds: event.target.checked
                              ? [...settings.catchAllDestinationIds, destination.id]
                              : settings.catchAllDestinationIds.filter(
                                  (id) => id !== destination.id,
                                ),
                          })
                        }
                      />
                      {destination.email}
                      {destination.status !== "verified" ? ` (${destination.status})` : ""}
                    </label>
                  ))}
              </div>
            </Field>
          </div>
        </section>
        <section className="settings-section">
          <div className="section-heading">
            <div>
              <h2>Alias generation defaults</h2>
              <p>Initial values for the web app and Chrome extension.</p>
            </div>
          </div>
          <div className="form-grid three">
            <Field label="Generation mode">
              <select
                value={settings.defaultGenerationMode}
                onChange={(event) =>
                  setSettings({
                    ...settings,
                    defaultGenerationMode: event.target.value as GenerationMode,
                  })
                }
              >
                <option value="site_random">Site + random</option>
                <option value="random">Random</option>
                <option value="manual">Manual</option>
              </select>
            </Field>
            <Field label="Site random length">
              <input
                type="number"
                min={4}
                max={32}
                value={settings.defaultSiteRandomLength}
                onChange={(event) =>
                  setSettings({ ...settings, defaultSiteRandomLength: Number(event.target.value) })
                }
              />
            </Field>
            <Field label="Random length">
              <input
                type="number"
                min={4}
                max={32}
                value={settings.defaultRandomLength}
                onChange={(event) =>
                  setSettings({ ...settings, defaultRandomLength: Number(event.target.value) })
                }
              />
            </Field>
            <Field
              group
              label="Number site aliases"
              hint="Use a site-specific number at the start of the random part."
            >
              <div className="check-list">
                <label>
                  <input
                    type="checkbox"
                    checked={settings.defaultIncrementalPrefix}
                    onChange={(event) =>
                      setSettings({
                        ...settings,
                        defaultIncrementalPrefix: event.target.checked,
                      })
                    }
                  />
                  Increment the number for each site alias
                </label>
              </div>
            </Field>
          </div>
        </section>
        <section className="settings-section">
          <div className="section-heading">
            <div>
              <h2>Chrome extension</h2>
              <p>Use this endpoint with your Cloudflare Access service token.</p>
            </div>
          </div>
          <div className="read-only-value">{window.location.origin}/api</div>
        </section>
        <div className="settings-save">
          {error ? <ErrorNotice error={error} /> : null}
          {saved ? (
            <output className="notice notice-success">
              <Check size={18} /> Settings saved.
            </output>
          ) : null}
          <button type="submit" className="button primary" disabled={busy}>
            <Save size={17} />
            {busy ? "Saving…" : "Save settings"}
          </button>
        </div>
      </form>
    </section>
  );
}
