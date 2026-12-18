import { ArrowLeft, Hash, RotateCcw, Save, Users } from "lucide-react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, query } from "../api.js";
import type { NumberingSite } from "@maskly/shared";
import { EmptyState, ErrorNotice, Field, formatDate, SearchBox } from "../components.js";

type NumberingPage = { items: NumberingSite[]; page: number; totalPages: number };

function parseNextNumber(value: string) {
  if (!value.trim()) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 1 ? number : null;
}

export function NumberingPage() {
  const queryClient = useQueryClient();
  const [selectedSiteKey, setSelectedSiteKey] = useState<string | null>(null);
  const selectedSiteKeyRef = useRef<string | null>(null);
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    };
  }, []);
  const sitesQuery = useInfiniteQuery({
    queryKey: ["numbering", search],
    queryFn: ({ pageParam, signal }) =>
      api<NumberingPage>(`/aliases/numbering${query({ q: search, page: pageParam, limit: 100 })}`, {
        signal,
      }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) =>
      lastPage.page < lastPage.totalPages ? lastPage.page + 1 : undefined,
  });
  const sites = sitesQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const loadError = sitesQuery.error ?? error;
  const selectedSite = sites.find((site) => site.siteKey === selectedSiteKey) ?? sites[0] ?? null;
  useEffect(() => {
    selectedSiteKeyRef.current = selectedSite?.siteKey ?? selectedSiteKey;
    if (selectedSite && selectedSite.siteKey !== selectedSiteKey) {
      setSelectedSiteKey(selectedSite.siteKey);
      setDraft(String(selectedSite.nextNumber));
    }
  }, [selectedSite, selectedSiteKey]);
  const virtualListRef = useRef<HTMLDivElement | null>(null);
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual manages measured DOM state.
  const virtualizer = useVirtualizer({
    count: sitesQuery.hasNextPage ? sites.length + 1 : sites.length,
    getScrollElement: () => virtualListRef.current,
    estimateSize: () => 58,
    getItemKey: (index) => sites[index]?.siteKey ?? `loading-${index}`,
    overscan: 8,
  });
  const virtualItems = virtualizer.getVirtualItems();
  useEffect(() => {
    const lastItem = virtualItems.at(-1);
    if (
      !lastItem ||
      sitesQuery.error ||
      !sitesQuery.hasNextPage ||
      sitesQuery.isFetchingNextPage ||
      sites.length === 0 ||
      lastItem.index < sites.length - 4
    )
      return;
    void sitesQuery.fetchNextPage();
  }, [sites.length, sitesQuery, virtualItems]);
  const parsedDraft = parseNextNumber(draft);

  function applyUpdate(updated: NumberingSite) {
    void queryClient.invalidateQueries({ queryKey: ["numbering"] });
    if (updated.siteKey === selectedSiteKeyRef.current) setDraft(String(updated.nextNumber));
  }

  async function patchSite(siteKey: string, nextNumber: number, message: string) {
    setSaving(true);
    setError(undefined);
    try {
      const updated = await api<NumberingSite>(
        `/aliases/numbering/${encodeURIComponent(siteKey)}`,
        {
          method: "PATCH",
          body: JSON.stringify({ nextNumber }),
        },
      );
      applyUpdate(updated);
      setToast(message);
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => setToast(null), 2200);
    } catch (value) {
      setError(value);
    } finally {
      setSaving(false);
    }
  }

  async function resetCounter() {
    if (!selectedSite) return;
    await patchSite(selectedSite.siteKey, 1, `Counter for ${selectedSite.siteKey} reset to 1`);
  }

  async function save() {
    if (!selectedSite) return;
    if (parsedDraft === null) {
      setError(new Error("Next number must be a positive integer."));
      return;
    }
    await patchSite(
      selectedSite.siteKey,
      parsedDraft,
      `Next number for ${selectedSite.siteKey} saved`,
    );
  }

  return (
    <section className="page numbering-page virtual-list-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Alias management</p>
          <h1>Numbering</h1>
          <p className="page-intro">
            Keep a next number for each site. When incremental prefixes are enabled in Settings, new
            site aliases use the next number in that site&apos;s sequence.
          </p>
        </div>
        <Link className="button secondary" to="/aliases">
          <ArrowLeft size={16} />
          Back to aliases
        </Link>
      </header>

      {loadError ? <ErrorNotice error={loadError} /> : null}

      <div className="numbering-layout">
        <section className="numbering-sites" aria-label="Sites">
          <div className="section-heading numbering-section-heading">
            <div>
              <h2>Sites</h2>
              <p>Select a site to edit its next number.</p>
            </div>
            <span className="count-pill">{sites.length}</span>
          </div>
          <SearchBox value={search} onChange={setSearch} placeholder="Search sites" />
          {sitesQuery.isPending ? (
            <div className="loading">Loading numbering settings…</div>
          ) : !sitesQuery.data ? null : sites.length === 0 ? (
            <EmptyState
              title={search ? "No matching sites" : "No sites yet"}
              detail={
                search
                  ? "Try a different search."
                  : "Create a site alias to start tracking a numbering sequence."
              }
            />
          ) : (
            <div className="numbering-site-list" ref={virtualListRef}>
              <div
                className="numbering-site-list-inner"
                style={{ height: `${virtualizer.getTotalSize()}px` }}
              >
                {virtualItems.map((virtualRow) => {
                  if (virtualRow.index >= sites.length) {
                    return (
                      <div
                        key={virtualRow.key}
                        className="numbering-load-row"
                        data-index={virtualRow.index}
                        ref={virtualizer.measureElement}
                        style={{ transform: `translateY(${virtualRow.start}px)` }}
                      >
                        {sitesQuery.isFetchingNextPage ? "Loading more…" : ""}
                      </div>
                    );
                  }
                  const site = sites[virtualRow.index]!;
                  return (
                    <button
                      type="button"
                      className={`numbering-site-item ${site.siteKey === selectedSiteKey ? "selected" : ""}`}
                      key={virtualRow.key}
                      data-index={virtualRow.index}
                      ref={virtualizer.measureElement}
                      style={{ transform: `translateY(${virtualRow.start}px)` }}
                      onClick={() => {
                        selectedSiteKeyRef.current = site.siteKey;
                        setSelectedSiteKey(site.siteKey);
                        setDraft(String(site.nextNumber));
                      }}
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
                      <span className="numbering-site-latest">{`#${site.nextNumber}`}</span>
                    </button>
                  );
                })}
              </div>
              {sitesQuery.error && sitesQuery.data ? (
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => void sitesQuery.fetchNextPage()}
                >
                  Retry loading more
                </button>
              ) : null}
            </div>
          )}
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
                <span>Next number</span>
                <strong>{selectedSite.nextNumber}</strong>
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
                label="Next generated number"
                hint="Set 10 here so the next numbered alias starts at 10."
              >
                <input
                  type="number"
                  min={1}
                  step={1}
                  inputMode="numeric"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                />
              </Field>
              <div className="numbering-actions">
                <button
                  type="button"
                  className="button ghost"
                  disabled={saving || selectedSite.nextNumber === 1}
                  onClick={() => void resetCounter()}
                >
                  <RotateCcw size={16} />
                  Reset
                </button>
                <button
                  type="submit"
                  className="button primary"
                  disabled={saving || parsedDraft === null}
                >
                  <Save size={16} />
                  {saving ? "Saving…" : "Save"}
                </button>
              </div>
            </form>
          </section>
        ) : null}
      </div>
      {toast ? <output className="toast">{toast}</output> : null}
    </section>
  );
}
