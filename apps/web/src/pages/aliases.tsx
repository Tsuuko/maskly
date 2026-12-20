import { siteLabelFromKey } from "@maskly/shared";
import type { Alias, AliasStatus, GenerationMode, Settings } from "@maskly/shared";
import { ArchiveRestore, Download, Filter, Hash, Pencil, Plus, Power, Trash2 } from "lucide-react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { api, download, query } from "../api.js";
import {
  Badge,
  Dialog,
  EmptyState,
  ErrorNotice,
  Field,
  formatDate,
  IconButton,
  Loading,
  SearchBox,
} from "../components.js";
import { useTableSelection } from "../rubber-band.js";

type PageData = { items: Alias[]; page: number; total: number; totalPages: number };

const PAGE_SIZE = 100;

const tabs: Array<{ value: AliasStatus; label: string }> = [
  { value: "active", label: "Active" },
  { value: "disabled", label: "Disabled" },
  { value: "deleted", label: "Deleted" },
];

export function AliasesPage() {
  const [status, setStatus] = useState<AliasStatus>("active");
  const [q, setQ] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  const [editing, setEditing] = useState<{
    alias: Alias | null;
    autoCreateUrl?: string;
    key?: string;
  } | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const handledLocation = useRef<string | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const siteUrl = params.get("siteUrl");
    if (siteUrl === null || handledLocation.current === location.key) return;
    handledLocation.current = location.key;
    params.delete("siteUrl");
    // Consume the trigger before loading settings so reload/back cannot replay it.
    void navigate(
      { pathname: location.pathname, search: params.toString(), hash: location.hash },
      { replace: true },
    );
    setEditing({ alias: null, autoCreateUrl: siteUrl, key: location.key });
  }, [location, navigate]);
  const tableWrapRef = useRef<HTMLDivElement | null>(null);
  const { selected, setSelected, arm, click, band, armed } = useTableSelection(tableWrapRef);
  const queryClient = useQueryClient();
  const aliasesQuery = useInfiniteQuery({
    queryKey: ["aliases", status, q],
    queryFn: ({ pageParam, signal }) =>
      api<PageData>(`/aliases${query({ status, q, page: pageParam, limit: PAGE_SIZE })}`, {
        signal,
      }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) =>
      lastPage.page < lastPage.totalPages ? lastPage.page + 1 : undefined,
  });
  const {
    data: queryData,
    error: queryError,
    isPending,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = aliasesQuery;
  const [actionError, setActionError] = useState<unknown>();
  const error = queryError ?? actionError;
  const setError = setActionError;
  const data = useMemo(
    () => ({
      items: queryData?.pages.flatMap((page) => page.items) ?? [],
    }),
    [queryData],
  );
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual manages measured DOM state.
  const virtualizer = useVirtualizer({
    count: hasNextPage ? data.items.length + 1 : data.items.length,
    getScrollElement: () => tableWrapRef.current,
    estimateSize: () => 72,
    getItemKey: (index) => data.items[index]?.id ?? `loading-${index}`,
    overscan: 8,
  });
  const virtualItems = virtualizer.getVirtualItems();
  useEffect(() => {
    const lastItem = virtualItems.at(-1);
    if (
      !lastItem ||
      queryError ||
      !hasNextPage ||
      isFetchingNextPage ||
      data.items.length === 0 ||
      lastItem.index < data.items.length - 8
    ) {
      return;
    }
    void fetchNextPage();
  }, [data.items.length, fetchNextPage, hasNextPage, isFetchingNextPage, queryError, virtualItems]);
  useEffect(
    () => () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    },
    [],
  );
  const copyAlias = useCallback(
    async (address: string) => {
      try {
        await navigator.clipboard.writeText(address);
        setToast("Alias copied");
        if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
        toastTimer.current = window.setTimeout(() => setToast(null), 2000);
      } catch (value) {
        setError(value);
      }
    },
    [setError],
  );
  const mutate = useCallback(
    async (alias: Alias, action: "toggle" | "delete" | "restore" | "permanent") => {
      if (action === "permanent" && !confirm(`Permanently delete ${alias.fullAddress}?`)) return;
      const path =
        action === "permanent" ? `/aliases/${alias.id}/permanent` : `/aliases/${alias.id}`;
      const init =
        action === "delete" || action === "permanent"
          ? { method: "DELETE" }
          : {
              method: "PATCH",
              body: JSON.stringify({
                status:
                  action === "restore"
                    ? "active"
                    : alias.status === "active"
                      ? "disabled"
                      : "active",
              }),
            };
      try {
        await api(path, init);
        setSelected((current) => {
          if (!current.has(alias.id)) return current;
          const next = new Set(current);
          next.delete(alias.id);
          return next;
        });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ["aliases"] }),
          queryClient.invalidateQueries({ queryKey: ["receive-logs"] }),
          queryClient.invalidateQueries({ queryKey: ["numbering"] }),
        ]);
      } catch (value) {
        setError(value);
      }
    },
    [queryClient, setSelected, setError],
  );
  const editAlias = useCallback((alias: Alias) => setEditing({ alias }), []);
  function toggleAll() {
    const allSelected =
      data.items.length > 0 && data.items.every((alias) => selected.has(alias.id));
    setSelected(allSelected ? new Set() : new Set(data.items.map((alias) => alias.id)));
  }
  async function bulkMutate(ids: string[], request: (id: string) => Promise<unknown>) {
    setError(undefined);
    const results = await Promise.allSettled(ids.map(request));
    const succeeded = new Set(ids.filter((_, index) => results[index]?.status === "fulfilled"));
    setSelected((current) => new Set([...current].filter((id) => !succeeded.has(id))));
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["aliases"] }),
      queryClient.invalidateQueries({ queryKey: ["receive-logs"] }),
      queryClient.invalidateQueries({ queryKey: ["numbering"] }),
    ]);
    const failures = results.filter((result) => result.status === "rejected");
    if (failures.length) {
      const reason: unknown = failures[0]!.reason;
      setError(
        new Error(
          `${failures.length} of ${ids.length} aliases could not be updated. ${reason instanceof Error ? reason.message : "Please retry."}`,
        ),
      );
    }
  }
  async function bulkDelete() {
    const ids = [...selected];
    if (!ids.length) return;
    if (status === "deleted" && !confirm(`Permanently delete ${ids.length} aliases?`)) return;
    await bulkMutate(ids, (id) =>
      api(status === "deleted" ? `/aliases/${id}/permanent` : `/aliases/${id}`, {
        method: "DELETE",
      }),
    );
  }
  async function bulkSetStatus(next: "active" | "disabled") {
    const ids = [...selected];
    if (!ids.length) return;
    await bulkMutate(ids, (id) =>
      api(`/aliases/${id}`, { method: "PATCH", body: JSON.stringify({ status: next }) }),
    );
  }
  return (
    <section className="page virtual-list-page virtual-table-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Address management</p>
          <h1>Aliases</h1>
        </div>
        <div className="header-actions">
          <Link className="button secondary" to="/aliases/numbering">
            <Hash size={17} />
            Numbering
          </Link>
          <button
            type="button"
            className="button secondary"
            onClick={() =>
              download(`/api/aliases/export${query({ format: "csv", status })}`).catch(setError)
            }
          >
            <Download size={17} />
            Export
          </button>
          <button
            type="button"
            className="button primary"
            onClick={() => setEditing({ alias: null })}
          >
            <Plus size={17} />
            Create alias
          </button>
        </div>
      </header>
      <div className="toolbar">
        <div className="tabs">
          {tabs.map((tab) => (
            <button
              type="button"
              key={tab.value}
              className={status === tab.value ? "active" : ""}
              onClick={() => {
                setStatus(tab.value);
                setSelected(new Set());
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {selected.size > 0 ? (
          <div className="bulk-actions">
            <span className="bulk-count">{selected.size} selected</span>
            {status === "deleted" ? null : (
              <button
                type="button"
                className="button ghost"
                onClick={() => void bulkSetStatus(status === "active" ? "disabled" : "active")}
              >
                <Power size={16} />
                {status === "active" ? "Bulk Disable" : "Bulk Enable"}
              </button>
            )}
            <button
              type="button"
              className="button ghost danger-text"
              onClick={() => void bulkDelete()}
            >
              <Trash2 size={16} />
              {status === "deleted" ? "Delete permanently" : "Bulk Delete"}
            </button>
          </div>
        ) : null}
        <SearchBox
          value={q}
          onChange={(value) => {
            setQ(value);
            setSelected(new Set());
          }}
          placeholder="Search aliases, sites, destinations"
        />
      </div>
      {error ? <ErrorNotice error={error} /> : null}
      {isPending && !queryData ? (
        <Loading />
      ) : !queryData ? null : data.items.length === 0 ? (
        <EmptyState
          title="No aliases here"
          detail={q ? "Try a different search." : `There are no ${status} aliases.`}
        />
      ) : (
        <>
          <div
            className={`table-wrap virtual-table-wrap${armed ? " selecting" : ""}`}
            ref={tableWrapRef}
          >
            <div
              className="rubber-band"
              aria-hidden="true"
              style={
                band
                  ? { left: band.left, top: band.top, width: band.width, height: band.height }
                  : undefined
              }
            />
            <div className="virtual-table aliases-table" role="table" aria-label="Aliases">
              <div className="aliases-grid virtual-table-header" role="row">
                <div className="aliases-cell select-cell" role="columnheader">
                  <input
                    type="checkbox"
                    checked={data.items.length > 0 && data.items.every((a) => selected.has(a.id))}
                    onChange={toggleAll}
                    aria-label="Select all"
                  />
                </div>
                {[
                  "Alias",
                  "Label / site",
                  "Destinations",
                  "Received",
                  "Last received",
                  "Created",
                  "Actions",
                ].map((label) => (
                  <div className="aliases-cell" role="columnheader" key={label}>
                    {label}
                  </div>
                ))}
              </div>
              <div
                className="virtual-table-body"
                role="rowgroup"
                style={{ height: `${virtualizer.getTotalSize()}px` }}
              >
                {virtualItems.map((virtualRow) => {
                  if (virtualRow.index >= data.items.length) {
                    return (
                      <div
                        className="virtual-table-load-row"
                        key={virtualRow.key}
                        data-index={virtualRow.index}
                        ref={virtualizer.measureElement}
                        style={{ transform: `translateY(${virtualRow.start}px)` }}
                        role="row"
                      >
                        {isFetchingNextPage ? "Loading more…" : ""}
                      </div>
                    );
                  }
                  const alias = data.items[virtualRow.index]!;
                  return (
                    <div
                      className="virtual-table-row"
                      key={virtualRow.key}
                      data-index={virtualRow.index}
                      ref={virtualizer.measureElement}
                      style={{ transform: `translateY(${virtualRow.start}px)` }}
                    >
                      <AliasRow
                        alias={alias}
                        isSelected={selected.has(alias.id)}
                        onToggle={click}
                        onStartDrag={arm}
                        onCopy={copyAlias}
                        onMutate={mutate}
                        onEdit={editAlias}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          {queryError && queryData && hasNextPage ? (
            <button type="button" className="button secondary" onClick={() => void fetchNextPage()}>
              Retry loading more
            </button>
          ) : null}
        </>
      )}
      {editing ? (
        <AliasDialog
          key={editing.key}
          alias={editing.alias}
          autoCreateUrl={editing.autoCreateUrl ?? null}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: ["aliases"] }),
              queryClient.invalidateQueries({ queryKey: ["receive-logs"] }),
              queryClient.invalidateQueries({ queryKey: ["numbering"] }),
            ]);
          }}
        />
      ) : null}
      {toast ? <output className="toast">{toast}</output> : null}
    </section>
  );
}

const AliasRow = memo(function AliasRow({
  alias,
  isSelected,
  onToggle,
  onStartDrag,
  onCopy,
  onMutate,
  onEdit,
}: {
  alias: Alias;
  isSelected: boolean;
  onToggle: (id: string) => void;
  onStartDrag: (event: React.MouseEvent, id: string) => void;
  onCopy: (address: string) => void;
  onMutate: (alias: Alias, action: "toggle" | "delete" | "restore" | "permanent") => void;
  onEdit: (alias: Alias) => void;
}) {
  return (
    <div
      data-id={alias.id}
      className={`aliases-grid aliases-row${isSelected ? " selected" : ""}`}
      role="row"
    >
      <div className="aliases-cell select-cell" role="cell">
        <input
          type="checkbox"
          checked={isSelected}
          onChange={() => onToggle(alias.id)}
          onMouseDown={(event) => onStartDrag(event, alias.id)}
          aria-label={`Select ${alias.fullAddress}`}
        />
      </div>
      <div className="aliases-cell" role="cell">
        <button
          type="button"
          className="link alias-address"
          onClick={() => onCopy(alias.fullAddress)}
        >
          {alias.fullAddress}
        </button>
        {alias.note ? <small className="alias-note">{alias.note}</small> : null}
      </div>
      <div className="aliases-cell" role="cell">
        <strong>{alias.label ?? "—"}</strong>
        <small>{`<${alias.siteKey || alias.siteUrl || "No site"}>`}</small>
        {alias.blockedSubjectPatterns?.length ? (
          <Badge tone="neutral">
            <Filter size={12} /> Subject filter
          </Badge>
        ) : null}
      </div>
      <div className="aliases-cell" role="cell">
        <div className="badge-stack">
          {alias.destinations.map((destination) => (
            <Badge
              key={destination.id}
              tone={destination.status === "verified" ? "success" : "warning"}
            >
              {destination.email}
            </Badge>
          ))}
        </div>
      </div>
      <div className="aliases-cell" role="cell">
        {alias.receiveCount.toLocaleString()}
      </div>
      <div className="aliases-cell" role="cell">
        {formatDate(alias.lastReceivedAt)}
      </div>
      <div className="aliases-cell" role="cell">
        {formatDate(alias.createdAt)}
      </div>
      <div className="aliases-cell" role="cell">
        <div className="row-actions">
          {alias.status === "deleted" ? (
            <>
              <IconButton label="Restore" onClick={() => onMutate(alias, "restore")}>
                <ArchiveRestore size={16} />
              </IconButton>
              <IconButton label="Permanently delete" onClick={() => onMutate(alias, "permanent")}>
                <Trash2 size={16} />
              </IconButton>
            </>
          ) : (
            <>
              <IconButton
                label={alias.status === "active" ? "Disable" : "Enable"}
                onClick={() => onMutate(alias, "toggle")}
              >
                <Power size={16} />
              </IconButton>
              <IconButton label="Delete" onClick={() => onMutate(alias, "delete")}>
                <Trash2 size={16} />
              </IconButton>
            </>
          )}
          <IconButton label="Edit" onClick={() => onEdit(alias)}>
            <Pencil size={16} />
          </IconButton>
        </div>
      </div>
    </div>
  );
});

export function AliasDialog({
  alias,
  onClose,
  onSaved,
  initialMode = null,
  initialLocalPart = "",
  initialDomain = "",
  autoCreateUrl = null,
}: {
  alias: Alias | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
  /** Optional pre-seed for a fresh create dialog (e.g. from a receive log row). */
  initialMode?: GenerationMode | null;
  initialLocalPart?: string;
  initialDomain?: string;
  autoCreateUrl?: string | null;
}) {
  const settingsQuery = useQuery({
    queryKey: ["settings"],
    queryFn: ({ signal }) => api<Settings>("/settings", { signal }),
  });
  const settings = settingsQuery.data ?? null;
  const [formError, setFormError] = useState<unknown>();
  const error = settingsQuery.error ?? formError;
  const setError = setFormError;
  const [saving, setSaving] = useState(false);
  const [autoCreating, setAutoCreating] = useState(autoCreateUrl !== null);
  const autoCreateStarted = useRef(false);
  const [createdAlias, setCreatedAlias] = useState<Alias | null>(null);
  const [copied, setCopied] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [mode, setMode] = useState<GenerationMode>(
    alias?.generationMode ??
      (autoCreateUrl !== null ? "site_random" : initialMode) ??
      "site_random",
  );
  const [siteName, setSiteName] = useState(alias?.siteKey?.split(".")[0] ?? "");
  const [localPart, setLocalPart] = useState(alias?.localPart ?? initialLocalPart);
  const [randomLength, setRandomLength] = useState(alias?.randomLength ?? 6);
  const [label, setLabel] = useState(alias?.label ?? "");
  const [siteUrl, setSiteUrl] = useState(alias?.siteUrl ?? autoCreateUrl ?? "");
  const [note, setNote] = useState(alias?.note ?? "");
  const [destinationIds, setDestinationIds] = useState<string[]>(
    alias ? alias.destinations.filter((d) => d.status === "verified").map((d) => d.id) : [],
  );
  const [blockedSubjectPatterns, setBlockedSubjectPatterns] = useState<string[]>(
    alias?.blockedSubjectPatterns ?? [],
  );
  const [domain, setDomain] = useState(alias?.domain ?? initialDomain);
  const [useNextNumber, setUseNextNumber] = useState(false);
  const siteNameTouched = useRef(false);
  const labelTouched = useRef(!!alias?.label);
  const siteUrlRevision = useRef(0);
  useEffect(() => {
    if (!settings || alias) return;
    const defaultMode =
      autoCreateUrl !== null ? "site_random" : (initialMode ?? settings.defaultGenerationMode);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initialize async settings-dependent form defaults
    setMode(defaultMode);
    if (initialLocalPart) setLocalPart(initialLocalPart);
    setRandomLength(
      defaultMode === "random" ? settings.defaultRandomLength : settings.defaultSiteRandomLength,
    );
    setUseNextNumber(settings.defaultIncrementalPrefix);
    if (settings.defaultDestinationId) setDestinationIds([settings.defaultDestinationId]);
    if (!initialDomain) {
      const defaultDomain = settings.domains.find((item) => item.isDefault) ?? settings.domains[0];
      if (defaultDomain) setDomain(defaultDomain.domain);
    }
  }, [alias, autoCreateUrl, initialDomain, initialLocalPart, initialMode, settings]);
  function handleSiteUrlChange(nextUrl: string) {
    setSiteUrl(nextUrl);
    const revision = ++siteUrlRevision.current;
    // When Site name / Label have not been manually edited, derive sensible
    // defaults from the URL so the user doesn't have to re-type them. tldts is
    // loaded lazily via dynamic import so it stays out of the initial bundle.
    void import("@maskly/shared/site-key").then(({ siteKeyFromUrlSync }) => {
      if (revision !== siteUrlRevision.current) return;
      const derived = siteLabelFromKey(siteKeyFromUrlSync(nextUrl));
      if (derived) {
        if (!siteNameTouched.current) setSiteName(derived);
        if (!labelTouched.current) setLabel(derived);
      }
    });
  }
  const save = useCallback(
    async (body: Record<string, unknown>) => {
      setSaving(true);
      setError(undefined);
      try {
        const saved = await api<Alias>(alias ? `/aliases/${alias.id}` : "/aliases", {
          method: alias ? "PATCH" : "POST",
          body: JSON.stringify(body),
        });
        if (alias) onClose();
        else setCreatedAlias(saved);
        await onSaved();
      } catch (value) {
        setError(value);
      } finally {
        setSaving(false);
        setAutoCreating(false);
      }
    },
    [alias, onClose, onSaved, setError],
  );
  useEffect(() => {
    if (alias || autoCreateUrl === null || autoCreateStarted.current) return;
    if (settingsQuery.error) {
      autoCreateStarted.current = true;
      setAutoCreating(false);
      return;
    }
    if (!settings) return;
    let cancelled = false;
    async function createFromUrl(requestedUrl: string, defaults: Settings) {
      try {
        const url = new URL(requestedUrl);
        if (url.protocol !== "http:" && url.protocol !== "https:") {
          throw new Error("Site URL must use HTTP or HTTPS.");
        }
        if (url.username || url.password) {
          throw new Error("Site URL must not contain credentials.");
        }
        const { siteKeyFromUrlSync } = await import("@maskly/shared/site-key");
        if (cancelled || autoCreateStarted.current) return;
        const name = siteLabelFromKey(siteKeyFromUrlSync(url.href));
        setSiteName(name);
        setLabel(name);
        setSiteUrl(url.href);
        const defaultDomain = defaults.domains.find((item) => item.isDefault);
        if (!defaultDomain?.verified) {
          throw new Error(
            "A verified default domain is required. Choose a domain to create the alias.",
          );
        }
        const destination = defaults.destinations.find(
          (item) => item.id === defaults.defaultDestinationId,
        );
        if (destination?.status !== "verified") {
          throw new Error(
            "A verified default destination is required. Choose a destination to create the alias.",
          );
        }
        // Claim the attempt after async preparation; StrictMode cleanup cancels only preparation.
        autoCreateStarted.current = true;
        await save({
          generationMode: "site_random",
          siteName: name,
          label: name,
          siteUrl: url.href,
          domain: defaultDomain.domain,
          destinationIds: [destination.id],
          randomLength: defaults.defaultSiteRandomLength,
          incrementalPrefix: defaults.defaultIncrementalPrefix,
          note: "",
          blockedSubjectPatterns: [],
        });
      } catch (value) {
        if (cancelled) return;
        autoCreateStarted.current = true;
        setError(value);
        setAutoCreating(false);
      }
    }
    void createFromUrl(autoCreateUrl, settings);
    return () => {
      cancelled = true;
    };
  }, [alias, autoCreateUrl, save, setError, settings, settingsQuery.error]);
  const verifiedDestinationIds = settings
    ? destinationIds.filter((id) =>
        settings.destinations.some((d) => d.id === id && d.status === "verified"),
      )
    : destinationIds;
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    await save(
      alias
        ? { label, siteUrl, note, destinationIds: verifiedDestinationIds, blockedSubjectPatterns }
        : {
            generationMode: mode,
            siteName,
            localPart,
            ...(settings && settings.domains.length > 1 && domain ? { domain } : {}),
            randomLength,
            incrementalPrefix: useNextNumber,
            destinationIds: verifiedDestinationIds,
            label,
            siteUrl,
            note,
            blockedSubjectPatterns,
          },
    );
  }
  if (createdAlias) {
    const createdAddress = createdAlias.fullAddress;
    return (
      <Dialog title="Alias created" onClose={onClose}>
        <div className="form alias-created">
          <p>Your alias is ready to use.</p>
          <button
            type="button"
            className="alias-created-address"
            title="Copy address"
            aria-describedby="alias-copy-status"
            autoFocus
            onClick={async () => {
              setError(undefined);
              try {
                await navigator.clipboard.writeText(createdAddress);
                setCopied(true);
              } catch {
                setCopied(false);
                setError(new Error("Could not copy the address. Select it and copy it manually."));
              }
            }}
          >
            {createdAddress}
          </button>
          <output id="alias-copy-status" className="alias-copy-status">
            {copied ? "Copied!" : "Tap the address to copy"}
          </output>
          {error ? <ErrorNotice error={error} /> : null}
          <footer className="dialog-actions">
            <button
              type="button"
              className="button ghost danger-text"
              disabled={deleting}
              onClick={async () => {
                setDeleting(true);
                setError(undefined);
                try {
                  await api(`/aliases/${createdAlias.id}`, { method: "DELETE" });
                  onClose();
                  await onSaved();
                } catch (value) {
                  setError(value);
                } finally {
                  setDeleting(false);
                }
              }}
            >
              <Trash2 size={16} />
              {deleting ? "Deleting…" : "Delete"}
            </button>
            <button type="button" className="button secondary" onClick={onClose}>
              Close
            </button>
          </footer>
        </div>
      </Dialog>
    );
  }
  if (autoCreating) {
    return (
      <Dialog title="Creating alias" onClose={onClose}>
        <div className="form">
          <Loading />
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog title={alias ? "Edit alias" : "Create alias"} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        {error ? <ErrorNotice error={error} /> : null}
        {alias ? (
          <div className="read-only-value">{alias.fullAddress}</div>
        ) : (
          <>
            {settings && settings.domains.length > 1 ? (
              <Field label="Domain">
                <select value={domain} onChange={(e) => setDomain(e.target.value)}>
                  {settings.domains.map((item) => (
                    <option key={item.id} value={item.domain}>
                      {item.domain}
                      {item.isDefault ? " (default)" : ""}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
            <Field group label="Generation mode">
              <div className="segmented">
                {(["site_random", "random", "manual"] as const).map((value) => (
                  <button
                    type="button"
                    key={value}
                    className={mode === value ? "active" : ""}
                    onClick={() => setMode(value)}
                  >
                    {value === "site_random"
                      ? "Site + random"
                      : value === "random"
                        ? "Random"
                        : "Manual"}
                  </button>
                ))}
              </div>
            </Field>
            {mode === "site_random" ? (
              <Field label="Site name">
                <input
                  required
                  value={siteName}
                  onChange={(e) => {
                    siteNameTouched.current = true;
                    setSiteName(e.target.value);
                  }}
                  placeholder="amazon"
                />
              </Field>
            ) : null}
            <Field label="Site URL">
              <input
                type="url"
                value={siteUrl}
                onChange={(e) => handleSiteUrlChange(e.target.value)}
                placeholder="https://example.com"
              />
            </Field>
            {mode === "manual" ? (
              <Field label="Local part">
                <input
                  required
                  value={localPart}
                  onChange={(e) => setLocalPart(e.target.value)}
                  placeholder="job-hunting"
                />
              </Field>
            ) : (
              <div className="field-row">
                <Field label="Random length">
                  <input
                    type="number"
                    min={4}
                    max={32}
                    value={randomLength}
                    onChange={(e) => setRandomLength(Number(e.target.value))}
                  />
                </Field>
                {mode === "site_random" ? (
                  <Field
                    group
                    label="Numbering"
                    hint="Prefix the site's next number, e.g. amazon-4xq."
                  >
                    <div className="check-list">
                      <label>
                        <input
                          type="checkbox"
                          checked={useNextNumber}
                          onChange={(event) => setUseNextNumber(event.target.checked)}
                        />
                        Use next number
                      </label>
                    </div>
                  </Field>
                ) : null}
              </div>
            )}
          </>
        )}
        <Field group label="Destinations">
          <div className="check-list">
            {settings?.destinations
              .filter((d) => d.status === "verified")
              .map((destination) => (
                <label key={destination.id}>
                  <input
                    type="checkbox"
                    checked={destinationIds.includes(destination.id)}
                    onChange={(e) =>
                      setDestinationIds(
                        e.target.checked
                          ? [...destinationIds, destination.id]
                          : destinationIds.filter((id) => id !== destination.id),
                      )
                    }
                  />
                  {destination.email}
                </label>
              ))}
          </div>
        </Field>
        <Field label="Label">
          <input
            value={label}
            onChange={(e) => {
              labelTouched.current = true;
              setLabel(e.target.value);
            }}
          />
        </Field>
        {alias ? (
          <Field label="Site URL">
            <input
              type="url"
              value={siteUrl}
              onChange={(e) => handleSiteUrlChange(e.target.value)}
              placeholder="https://example.com"
            />
          </Field>
        ) : null}
        <Field label="Note">
          <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <Field
          label="Blocked subjects"
          hint="Reject this alias when the decoded subject contains any pattern. One per line, case-insensitive partial match."
        >
          <textarea
            rows={3}
            placeholder={"newsletter\nunsubscribe"}
            value={blockedSubjectPatterns.join("\n")}
            onChange={(event) => setBlockedSubjectPatterns(event.target.value.split(/\r?\n/))}
          />
        </Field>
        <footer className="dialog-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="button primary"
            disabled={saving || verifiedDestinationIds.length === 0}
          >
            {saving ? "Saving…" : alias ? "Save changes" : "Create alias"}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
