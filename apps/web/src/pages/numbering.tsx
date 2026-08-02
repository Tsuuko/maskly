import { ArrowLeft, Hash, Save, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api.js";
import { EmptyState, ErrorNotice, Field, formatDate, SearchBox } from "../components.js";

type NumberingSite = {
  siteKey: string;
  aliasCount: number;
  latestNumber: number;
  updatedAt: string;
};

function parseLatestNumber(value: string) {
  if (!value.trim()) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

export function NumberingPage() {
  const [sites, setSites] = useState<NumberingSite[] | null>(null);
  const [selectedSiteKey, setSelectedSiteKey] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<NumberingSite[]>("/aliases/numbering")
      .then((value) => {
        if (cancelled) return;
        setSites(value);
        setSelectedSiteKey((current) => current ?? value[0]?.siteKey ?? null);
      })
      .catch((value) => {
        if (!cancelled) setError(value);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedSite = sites?.find((site) => site.siteKey === selectedSiteKey) ?? null;
  const filteredSites = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    if (!query) return sites ?? [];
    return (sites ?? []).filter((site) => site.siteKey.toLocaleLowerCase().includes(query));
  }, [search, sites]);

  useEffect(() => {
    if (selectedSite) setDraft(String(selectedSite.latestNumber));
  }, [selectedSite]);

  const parsedDraft = parseLatestNumber(draft);

  async function save() {
    if (!selectedSite) return;
    if (parsedDraft === null) {
      setError(new Error("Latest number must be a non-negative integer."));
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      const updated = await api<NumberingSite>(
        `/aliases/numbering/${encodeURIComponent(selectedSite.siteKey)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ latestNumber: parsedDraft }),
        },
      );
      setSites(
        (current) =>
          current?.map((site) => (site.siteKey === updated.siteKey ? updated : site)) ?? current,
      );
      setToast(`Latest number for ${updated.siteKey} saved`);
      window.setTimeout(() => setToast(null), 2200);
    } catch (value) {
      setError(value);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="page numbering-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Alias management</p>
          <h1>Numbering</h1>
          <p className="page-intro">
            Keep a latest number for each site. When incremental prefixes are enabled in Settings,
            new site aliases use the next number in that site&apos;s sequence.
          </p>
        </div>
        <Link className="button secondary" to="/aliases">
          <ArrowLeft size={16} />
          Back to aliases
        </Link>
      </header>

      {error ? <ErrorNotice error={error} /> : null}

      {!sites ? (
        <div className="loading">Loading numbering settings…</div>
      ) : sites.length === 0 ? (
        <EmptyState
          title="No sites yet"
          detail="Create a site alias to start tracking a numbering sequence."
        />
      ) : (
        <div className="numbering-layout">
          <section className="numbering-sites" aria-label="Sites">
            <div className="section-heading numbering-section-heading">
              <div>
                <h2>Sites</h2>
                <p>Select a site to edit its latest number.</p>
              </div>
              <span className="count-pill">{sites.length}</span>
            </div>
            <SearchBox value={search} onChange={setSearch} placeholder="Search sites" />
            <div className="numbering-site-list">
              {filteredSites.length ? (
                filteredSites.map((site) => (
                  <button
                    type="button"
                    className={`numbering-site-item ${
                      site.siteKey === selectedSiteKey ? "selected" : ""
                    }`}
                    key={site.siteKey}
                    onClick={() => setSelectedSiteKey(site.siteKey)}
                  >
                    <span className="numbering-site-icon">
                      <Hash size={16} />
                    </span>
                    <span className="numbering-site-copy">
                      <strong>{site.siteKey}</strong>
                      <small>
                        {site.aliasCount} {site.aliasCount === 1 ? "alias" : "aliases"}
                      </small>
                    </span>
                    <span className="numbering-site-latest">
                      {site.latestNumber > 0 ? `#${site.latestNumber}` : "—"}
                    </span>
                  </button>
                ))
              ) : (
                <p className="numbering-no-results">No sites match your search.</p>
              )}
            </div>
          </section>

          {selectedSite ? (
            <section
              className="numbering-detail"
              aria-label={`Numbering for ${selectedSite.siteKey}`}
            >
              <div className="numbering-detail-header">
                <div>
                  <p className="eyebrow">Site sequence</p>
                  <h2>{selectedSite.siteKey}</h2>
                  <p className="muted">
                    The value is only a guide. Saving a lower or higher number takes effect on the
                    next generated site alias.
                  </p>
                </div>
                <span className="numbering-status">
                  <Hash size={15} />
                  Site based
                </span>
              </div>

              <div className="numbering-stats">
                <div>
                  <span>Latest number</span>
                  <strong>{selectedSite.latestNumber > 0 ? selectedSite.latestNumber : "—"}</strong>
                </div>
                <div>
                  <span>Aliases</span>
                  <strong>
                    <Users size={16} />
                    {selectedSite.aliasCount}
                  </strong>
                </div>
                <div>
                  <span>Updated</span>
                  <strong>{formatDate(selectedSite.updatedAt)}</strong>
                </div>
              </div>

              <form
                className="numbering-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void save();
                }}
              >
                <Field
                  label="Latest number"
                  hint="Set 10 here to start the next numbered alias at 11."
                >
                  <input
                    type="number"
                    min={0}
                    step={1}
                    inputMode="numeric"
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                  />
                </Field>
                <div className="numbering-preview">
                  <span>Next generated number</span>
                  <strong>{parsedDraft === null ? "—" : parsedDraft + 1}</strong>
                </div>
                <button
                  type="submit"
                  className="button primary"
                  disabled={saving || parsedDraft === null}
                >
                  <Save size={16} />
                  {saving ? "Saving…" : "Save latest number"}
                </button>
              </form>
            </section>
          ) : null}
        </div>
      )}
      {toast ? <output className="toast">{toast}</output> : null}
    </section>
  );
}
