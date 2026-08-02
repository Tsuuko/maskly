import {
  type GenerationMode,
  MAX_BLOCKED_SENDERS_PER_TYPE,
  normalizeBlockedSenderAddress,
  normalizeBlockedSenderDomain,
  type Settings,
  validateBlockedSenderAddress,
  validateBlockedSenderDomain,
} from "@maskly/shared";
import { Check, RefreshCw, Save } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../api.js";
import { Badge, ErrorNotice, Field, formatDate, Loading } from "../components.js";
export function SettingsPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<unknown>();
  const [blockedSenderError, setBlockedSenderError] = useState<"address" | "domain" | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setSettings(await api("/settings"));
    } catch (value) {
      setError(value);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  async function sync() {
    setBusy(true);
    setError(undefined);
    setBlockedSenderError(null);
    setSaved(false);
    try {
      await api("/destinations/sync", { method: "POST" });
      await load();
    } catch (value) {
      setError(value);
    } finally {
      setBusy(false);
    }
  }
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!settings) return;
    const invalidAddress = settings.blockedSenderAddresses
      .map((value, index) => ({
        error: value.trim() ? validateBlockedSenderAddress(value) : null,
        index,
      }))
      .find((item) => item.error);
    if (invalidAddress?.error) {
      setSaved(false);
      setBlockedSenderError("address");
      setError(
        new Error(`Email address on line ${invalidAddress.index + 1}: ${invalidAddress.error}`),
      );
      return;
    }
    const invalidDomain = settings.blockedSenderDomains
      .map((value, index) => ({
        error: value.trim() ? validateBlockedSenderDomain(value) : null,
        index,
      }))
      .find((item) => item.error);
    if (invalidDomain?.error) {
      setSaved(false);
      setBlockedSenderError("domain");
      setError(new Error(`Domain on line ${invalidDomain.index + 1}: ${invalidDomain.error}`));
      return;
    }
    setBusy(true);
    setError(undefined);
    setBlockedSenderError(null);
    setSaved(false);
    try {
      await api("/settings", { method: "PATCH", body: JSON.stringify(settings) });
      setSettings(await api<Settings>("/settings"));
      setSaved(true);
    } catch (value) {
      setError(value);
    } finally {
      setBusy(false);
    }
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
              <h2>Email domain</h2>
              <p>The single domain accepted by the email worker.</p>
            </div>
          </div>
          <div className="read-only-value">{settings.emailDomain}</div>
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
                  .filter((d) => d.status === "verified")
                  .map((destination) => (
                    <option key={destination.id} value={destination.id}>
                      {destination.email}
                    </option>
                  ))}
              </select>
            </Field>
            <Field label="Catch-all destinations">
              <div className="check-list">
                {settings.destinations
                  .filter((d) => d.status === "verified")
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
              <h2>Blocked senders</h2>
              <p>
                Reject matching SMTP envelope or From addresses before forwarding. Domain rules
                include subdomains.
              </p>
            </div>
          </div>
          <div className="form-grid">
            <Field
              label="Email addresses"
              hint={`One complete email address per line. ${blockedSenderCount(settings.blockedSenderAddresses, normalizeBlockedSenderAddress)} / ${MAX_BLOCKED_SENDERS_PER_TYPE}.`}
            >
              <textarea
                className={blockedSenderError === "address" ? "input-error" : undefined}
                rows={6}
                placeholder={"sender@example.com\nnewsletter@example.org"}
                value={settings.blockedSenderAddresses.join("\n")}
                onChange={(event) =>
                  setSettings({
                    ...settings,
                    blockedSenderAddresses: event.target.value.split(/\r?\n/),
                  })
                }
                onInput={() => {
                  setBlockedSenderError(null);
                  setError(undefined);
                }}
              />
            </Field>
            <Field
              label="Domains"
              hint={`One domain per line. Subdomains are also blocked. ${blockedSenderCount(settings.blockedSenderDomains, normalizeBlockedSenderDomain)} / ${MAX_BLOCKED_SENDERS_PER_TYPE}.`}
            >
              <textarea
                className={blockedSenderError === "domain" ? "input-error" : undefined}
                rows={6}
                placeholder={"example.com\nmail.example.org"}
                value={settings.blockedSenderDomains.join("\n")}
                onChange={(event) =>
                  setSettings({
                    ...settings,
                    blockedSenderDomains: event.target.value.split(/\r?\n/),
                  })
                }
                onInput={() => {
                  setBlockedSenderError(null);
                  setError(undefined);
                }}
              />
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

function blockedSenderCount(values: string[], normalize: (value: string) => string): number {
  return new Set(values.map(normalize).filter(Boolean)).size;
}
