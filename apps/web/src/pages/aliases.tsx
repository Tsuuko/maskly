import { siteKeyFromUrl, siteLabelFromKey } from "@maskly/shared";
import type { Alias, AliasStatus, GenerationMode, Settings } from "@maskly/shared";
import { ArchiveRestore, Download, Filter, Hash, Pencil, Plus, Power, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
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
  Pagination,
  SearchBox,
} from "../components.js";

type PageData = { items: Alias[]; page: number; total: number; totalPages: number };
type DragState = {
  x0: number;
  y0: number;
  x: number;
  y: number;
  checking: boolean;
  originX: number;
  originY: number;
  scrollLeft: number;
};
const tabs: Array<{ value: AliasStatus; label: string }> = [
  { value: "active", label: "Active" },
  { value: "disabled", label: "Disabled" },
  { value: "deleted", label: "Deleted" },
];

export function AliasesPage() {
  const [status, setStatus] = useState<AliasStatus>("active");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<PageData | null>(null);
  const [error, setError] = useState<unknown>();
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  const [editing, setEditing] = useState<Alias | "new" | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const dragPending = useRef<{ x: number; y: number; checking: boolean } | null>(null);
  const [armDrag, setArmDrag] = useState(false);
  const baseSelected = useRef<Set<string>>(new Set());
  const tableWrapRef = useRef<HTMLDivElement | null>(null);
  const load = useCallback(async () => {
    try {
      setError(undefined);
      setData(await api(`/aliases${query({ status, q, page })}`));
    } catch (value) {
      setError(value);
    }
  }, [status, q, page]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(
    () => () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    },
    [],
  );
  useEffect(() => {
    if (!armDrag) return;
    const move = (event: MouseEvent) => {
      const pending = dragPending.current;
      if (!pending) return;
      if (!dragRef.current) {
        // A plain click must stay a native checkbox toggle, so the rubber band
        // only engages once the pointer actually moves.
        if (Math.abs(event.clientX - pending.x) + Math.abs(event.clientY - pending.y) < 4) return;
        const wrap = tableWrapRef.current;
        if (!wrap) return;
        window.getSelection()?.removeAllRanges();
        dragRef.current = {
          x0: pending.x,
          y0: pending.y,
          x: pending.x,
          y: pending.y,
          checking: pending.checking,
          originX: wrap.getBoundingClientRect().left,
          originY: wrap.getBoundingClientRect().top,
          scrollLeft: wrap.scrollLeft,
        };
        setDrag(dragRef.current);
      }
      const current = dragRef.current;
      current.x = event.clientX;
      current.y = event.clientY;
      setDrag({ ...current });
      applyRange(current);
    };
    const up = () => {
      dragPending.current = null;
      setArmDrag(false);
      const current = dragRef.current;
      if (current) {
        applyRange(current);
        // The click that follows mouseup would natively toggle the starting
        // checkbox on top of the applied range; swallow it for this tick.
        window.addEventListener("click", (event) => event.stopPropagation(), {
          capture: true,
          once: true,
        });
      }
      dragRef.current = null;
      setDrag(null);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, [armDrag]);
  async function copyAlias(address: string) {
    try {
      await navigator.clipboard.writeText(address);
      setToast("Alias copied");
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => setToast(null), 2000);
    } catch (value) {
      setError(value);
    }
  }
  async function mutate(alias: Alias, action: "toggle" | "delete" | "restore" | "permanent") {
    const path = action === "permanent" ? `/aliases/${alias.id}/permanent` : `/aliases/${alias.id}`;
    const init =
      action === "delete" || action === "permanent"
        ? { method: "DELETE" }
        : {
            method: "PATCH",
            body: JSON.stringify({
              status:
                action === "restore" ? "active" : alias.status === "active" ? "disabled" : "active",
            }),
          };
    try {
      await api(path, init);
      await load();
    } catch (value) {
      setError(value);
    }
  }
  function toggleRow(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function applyRange(d: DragState) {
    const x0 = Math.min(d.x0, d.x);
    const x1 = Math.max(d.x0, d.x);
    const y0 = Math.min(d.y0, d.y);
    const y1 = Math.max(d.y0, d.y);
    setSelected(() => {
      const next = new Set(baseSelected.current);
      for (const checkbox of tableWrapRef.current?.querySelectorAll<HTMLTableRowElement>(
        "tbody input[type=checkbox]",
      ) ?? []) {
        const rect = checkbox.getBoundingClientRect();
        const inside = rect.left < x1 && rect.right > x0 && rect.top < y1 && rect.bottom > y0;
        if (!inside) continue;
        const id = checkbox.closest("tr")?.dataset.aliasId;
        if (!id) continue;
        if (d.checking) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }
  function startDrag(event: React.MouseEvent, alias: Alias) {
    dragPending.current = {
      x: event.clientX,
      y: event.clientY,
      checking: !selected.has(alias.id),
    };
    baseSelected.current = new Set(selected);
    setArmDrag(true);
  }
  function toggleAll() {
    if (!data) return;
    const allSelected = data.items.every((alias) => selected.has(alias.id));
    setSelected(allSelected ? new Set() : new Set(data.items.map((alias) => alias.id)));
  }
  async function bulkDelete() {
    const ids = [...selected];
    if (!ids.length) return;
    try {
      await Promise.all(
        ids.map((id) =>
          api(status === "deleted" ? `/aliases/${id}/permanent` : `/aliases/${id}`, {
            method: "DELETE",
          }),
        ),
      );
      setSelected(new Set());
      await load();
    } catch (value) {
      setError(value);
    }
  }
  async function bulkSetStatus(next: "active" | "disabled") {
    const ids = [...selected];
    if (!ids.length) return;
    try {
      await Promise.all(
        ids.map((id) =>
          api(`/aliases/${id}`, { method: "PATCH", body: JSON.stringify({ status: next }) }),
        ),
      );
      setSelected(new Set());
      await load();
    } catch (value) {
      setError(value);
    }
  }
  return (
    <section className="page">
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
          <button type="button" className="button primary" onClick={() => setEditing("new")}>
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
                setPage(1);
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
            {status !== "deleted" ? (
              <button
                type="button"
                className="button ghost"
                disabled={!data}
                onClick={() => void bulkSetStatus(status === "active" ? "disabled" : "active")}
              >
                <Power size={16} />
                {status === "active" ? "Bulk Disable" : "Bulk Enable"}
              </button>
            ) : null}
            <button
              type="button"
              className="button ghost danger-text"
              disabled={!data}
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
            setPage(1);
            setSelected(new Set());
          }}
          placeholder="Search aliases, sites, destinations"
        />
      </div>
      {error ? <ErrorNotice error={error} /> : null}
      {!data ? (
        <Loading />
      ) : data.items.length === 0 ? (
        <EmptyState
          title="No aliases here"
          detail={q ? "Try a different search." : `There are no ${status} aliases.`}
        />
      ) : (
        <>
          <div className={`table-wrap${drag ? " selecting" : ""}`} ref={tableWrapRef}>
            {drag ? (
              <div
                className="rubber-band"
                style={{
                  left: Math.min(drag.x0, drag.x) - drag.originX + drag.scrollLeft,
                  top: Math.min(drag.y0, drag.y) - drag.originY,
                  width: Math.abs(drag.x - drag.x0),
                  height: Math.abs(drag.y - drag.y0),
                }}
              />
            ) : null}
            <table>
              <thead>
                <tr>
                  <th className="select-cell">
                    <input
                      type="checkbox"
                      checked={!!data.items.length && data.items.every((a) => selected.has(a.id))}
                      onChange={toggleAll}
                      aria-label="Select all"
                    />
                  </th>
                  <th>Alias</th>
                  <th>Label / site</th>
                  <th>Destinations</th>
                  <th>Received</th>
                  <th>Last received</th>
                  <th>Created</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {data.items.map((alias) => (
                  <tr
                    key={alias.id}
                    data-alias-id={alias.id}
                    className={selected.has(alias.id) ? "selected" : ""}
                  >
                    <td className="select-cell">
                      <input
                        type="checkbox"
                        checked={selected.has(alias.id)}
                        onChange={() => toggleRow(alias.id)}
                        onMouseDown={(event) => startDrag(event, alias)}
                        aria-label={`Select ${alias.fullAddress}`}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="link alias-address"
                        onClick={() => copyAlias(alias.fullAddress)}
                      >
                        {alias.fullAddress}
                      </button>
                      {alias.note ? <small className="alias-note">{alias.note}</small> : null}
                    </td>
                    <td>
                      <strong>{alias.label ?? "—"}</strong>
                      <small>{alias.siteKey ?? alias.siteUrl ?? "No site"}</small>
                      {alias.blockedSubjectPatterns?.length ? (
                        <Badge tone="neutral">
                          <Filter size={12} /> Subject filter
                        </Badge>
                      ) : null}
                    </td>
                    <td>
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
                    </td>
                    <td>{alias.receiveCount.toLocaleString()}</td>
                    <td>{formatDate(alias.lastReceivedAt)}</td>
                    <td>{formatDate(alias.createdAt)}</td>
                    <td>
                      <div className="row-actions">
                        {alias.status === "deleted" ? (
                          <>
                            <IconButton label="Restore" onClick={() => mutate(alias, "restore")}>
                              <ArchiveRestore size={16} />
                            </IconButton>
                            <IconButton
                              label="Permanently delete"
                              onClick={() => mutate(alias, "permanent")}
                            >
                              <Trash2 size={16} />
                            </IconButton>
                          </>
                        ) : (
                          <>
                            <IconButton
                              label={alias.status === "active" ? "Disable" : "Enable"}
                              onClick={() => mutate(alias, "toggle")}
                            >
                              <Power size={16} />
                            </IconButton>
                            <IconButton label="Delete" onClick={() => mutate(alias, "delete")}>
                              <Trash2 size={16} />
                            </IconButton>
                          </>
                        )}
                        <IconButton label="Edit" onClick={() => setEditing(alias)}>
                          <Pencil size={16} />
                        </IconButton>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination
            page={data.page}
            totalPages={data.totalPages}
            onPage={(p) => {
              setPage(p);
              setSelected(new Set());
            }}
          />
        </>
      )}
      {editing ? (
        <AliasDialog
          alias={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await load();
          }}
        />
      ) : null}
      {toast ? <output className="toast">{toast}</output> : null}
    </section>
  );
}

function AliasDialog({
  alias,
  onClose,
  onSaved,
}: {
  alias: Alias | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState<unknown>();
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<GenerationMode>(alias?.generationMode ?? "site_random");
  const [siteName, setSiteName] = useState(alias?.siteKey?.split(".")[0] ?? "");
  const [localPart, setLocalPart] = useState(alias?.localPart ?? "");
  const [randomLength, setRandomLength] = useState(alias?.randomLength ?? 6);
  const [label, setLabel] = useState(alias?.label ?? "");
  const [siteUrl, setSiteUrl] = useState(alias?.siteUrl ?? "");
  const [note, setNote] = useState(alias?.note ?? "");
  const [destinationIds, setDestinationIds] = useState<string[]>(alias?.destinationIds ?? []);
  const [blockedSubjectPatterns, setBlockedSubjectPatterns] = useState<string[]>(
    alias?.blockedSubjectPatterns ?? [],
  );
  const [domain, setDomain] = useState(alias?.domain ?? "");
  const [useNextNumber, setUseNextNumber] = useState(false);
  const [siteNameTouched, setSiteNameTouched] = useState(false);
  const [labelTouched, setLabelTouched] = useState(!!alias?.label);
  useEffect(() => {
    api<Settings>("/settings")
      .then((value) => {
        setSettings(value);
        if (!alias) {
          setMode(value.defaultGenerationMode);
          setRandomLength(
            value.defaultGenerationMode === "random"
              ? value.defaultRandomLength
              : value.defaultSiteRandomLength,
          );
          setUseNextNumber(value.defaultIncrementalPrefix);
          if (value.defaultDestinationId) setDestinationIds([value.defaultDestinationId]);
          const defaultDomain = value.domains.find((item) => item.isDefault) ?? value.domains[0];
          if (defaultDomain && !alias) setDomain(defaultDomain.domain);
        }
      })
      .catch(setError);
  }, [alias]);
  function handleSiteUrlChange(nextUrl: string) {
    setSiteUrl(nextUrl);
    // When Site name / Label have not been manually edited, derive sensible
    // defaults from the URL so the user doesn't have to re-type them.
    void siteKeyFromUrl(nextUrl).then((key) => {
      const derived = siteLabelFromKey(key);
      if (derived) {
        if (!siteNameTouched) setSiteName(derived);
        if (!labelTouched) setLabel(derived);
      }
    });
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(undefined);
    try {
      const body = alias
        ? { label, siteUrl, note, destinationIds, blockedSubjectPatterns }
        : {
            generationMode: mode,
            siteName,
            localPart,
            ...(settings && settings.domains.length > 1 && domain ? { domain } : {}),
            randomLength,
            incrementalPrefix: useNextNumber,
            destinationIds,
            label,
            siteUrl,
            note,
            blockedSubjectPatterns,
          };
      await api(alias ? `/aliases/${alias.id}` : "/aliases", {
        method: alias ? "PATCH" : "POST",
        body: JSON.stringify(body),
      });
      await onSaved();
    } catch (value) {
      setError(value);
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog title={alias ? "Edit alias" : "Create alias"} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        {error ? <ErrorNotice error={error} /> : null}
        {!alias ? (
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
            <Field label="Generation mode">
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
                    setSiteNameTouched(true);
                    setSiteName(e.target.value);
                  }}
                  placeholder="amazon"
                />
              </Field>
            ) : null}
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
                  <Field label="Numbering" hint="Prefix the site's next number, e.g. amazon-4xq.">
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
        ) : (
          <div className="read-only-value">{alias.fullAddress}</div>
        )}
        <Field label="Destinations">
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
              setLabelTouched(true);
              setLabel(e.target.value);
            }}
          />
        </Field>
        <Field label="Site URL">
          <input
            type="url"
            value={siteUrl}
            onChange={(e) => handleSiteUrlChange(e.target.value)}
            placeholder="https://example.com"
          />
        </Field>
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
            disabled={saving || destinationIds.length === 0}
          >
            {saving ? "Saving…" : alias ? "Save changes" : "Create alias"}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}
