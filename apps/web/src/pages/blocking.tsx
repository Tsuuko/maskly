import {
  MAX_BLOCKED_SENDERS_PER_TYPE,
  normalizeBlockedSenderAddress,
  normalizeBlockedSenderDomain,
  normalizeSubjectPattern,
  validateBlockedSenderAddress,
  validateBlockedSenderDomain,
  validateSubjectPattern,
} from "@maskly/shared";
import { Check, Save } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../api.js";
import { ErrorNotice, Field, Loading } from "../components.js";

type BlockingSettings = {
  blockedSenderAddresses: string[];
  blockedSenderDomains: string[];
  blockedSubjectPatterns: string[];
};

export function BlockingPage() {
  const [settings, setSettings] = useState<BlockingSettings | null>(null);
  const [error, setError] = useState<unknown>();
  const [fieldError, setFieldError] = useState<"address" | "domain" | "subject" | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setSettings(await api<BlockingSettings>("/blocking"));
    } catch (value) {
      setError(value);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!settings) return;
    const invalidLine = async (
      values: string[],
      validate: (value: string) => string | null | Promise<string | null>,
      field: "address" | "domain" | "subject",
    ) => {
      for (let index = 0; index < values.length; index++) {
        const value = values[index];
        if (value === undefined) continue;
        const error = value.trim() ? await validate(value) : null;
        if (error) {
          setSaved(false);
          setFieldError(field);
          setError(new Error(`Line ${index + 1}: ${error}`));
          return true;
        }
      }
      return false;
    };
    if (
      (await invalidLine(
        settings.blockedSenderAddresses,
        validateBlockedSenderAddress,
        "address",
      )) ||
      (await invalidLine(settings.blockedSenderDomains, validateBlockedSenderDomain, "domain")) ||
      (await invalidLine(settings.blockedSubjectPatterns, validateSubjectPattern, "subject"))
    ) {
      return;
    }
    setBusy(true);
    setError(undefined);
    setFieldError(null);
    setSaved(false);
    try {
      await api("/blocking", { method: "PATCH", body: JSON.stringify(settings) });
      setSettings(await api<BlockingSettings>("/blocking"));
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
          <p className="eyebrow">Inbound filtering</p>
          <h1>Blocking</h1>
        </div>
      </header>
      <form className="settings-layout" onSubmit={save}>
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
              hint={`One complete email address per line. ${blockedCount(settings.blockedSenderAddresses, normalizeBlockedSenderAddress)} / ${MAX_BLOCKED_SENDERS_PER_TYPE}.`}
            >
              <textarea
                className={fieldError === "address" ? "input-error" : undefined}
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
                  setFieldError(null);
                  setError(undefined);
                }}
              />
            </Field>
            <Field
              label="Domains"
              hint={`One domain per line. Subdomains are also blocked. ${blockedCount(settings.blockedSenderDomains, normalizeBlockedSenderDomain)} / ${MAX_BLOCKED_SENDERS_PER_TYPE}.`}
            >
              <textarea
                className={fieldError === "domain" ? "input-error" : undefined}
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
                  setFieldError(null);
                  setError(undefined);
                }}
              />
            </Field>
          </div>
        </section>
        <section className="settings-section">
          <div className="section-heading">
            <div>
              <h2>Blocked subjects</h2>
              <p>
                Reject catch-all emails whose decoded subject contains any pattern. Matching is
                case-insensitive and partial.
              </p>
            </div>
          </div>
          <div className="form-grid">
            <Field
              label="Subject patterns"
              hint={`One pattern per line. ${blockedCount(settings.blockedSubjectPatterns, normalizeSubjectPattern)} / ${MAX_BLOCKED_SENDERS_PER_TYPE}.`}
            >
              <textarea
                className={fieldError === "subject" ? "input-error" : undefined}
                rows={6}
                placeholder={"newsletter\nunsubscribe\n【重要】"}
                value={settings.blockedSubjectPatterns.join("\n")}
                onChange={(event) =>
                  setSettings({
                    ...settings,
                    blockedSubjectPatterns: event.target.value.split(/\r?\n/),
                  })
                }
                onInput={() => {
                  setFieldError(null);
                  setError(undefined);
                }}
              />
            </Field>
          </div>
        </section>
        <div className="settings-save">
          {error ? <ErrorNotice error={error} /> : null}
          {saved ? (
            <output className="notice notice-success">
              <Check size={18} /> Blocking settings saved.
            </output>
          ) : null}
          <button type="submit" className="button primary" disabled={busy}>
            <Save size={17} />
            {busy ? "Saving…" : "Save blocking settings"}
          </button>
        </div>
      </form>
    </section>
  );
}

function blockedCount(values: string[], normalize: (value: string) => string): number {
  return new Set(values.map(normalize).filter(Boolean)).size;
}
