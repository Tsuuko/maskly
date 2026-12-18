import type { FailedInboxDetail as Detail, FailedInboxItem } from "@maskly/shared";
import {
  Archive,
  ArchiveRestore,
  Download,
  Image,
  Mail,
  MailOpen,
  Paperclip,
  Trash2,
} from "lucide-react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api, download, query } from "../api.js";
import {
  Badge,
  Dialog,
  EmptyState,
  ErrorNotice,
  formatBytes,
  formatDate,
  IconButton,
  Loading,
  SearchBox,
} from "../components.js";
import { useTableSelection } from "../rubber-band.js";

type PageData = { items: FailedInboxItem[]; page: number; totalPages: number };
const PAGE_SIZE = 100;
export function FailedInboxPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("unread");
  const [loadExternalImages, setLoadExternalImages] = useState(false);
  const tableWrapRef = useRef<HTMLDivElement | null>(null);
  const { selected, setSelected, arm, click, band, armed } = useTableSelection(tableWrapRef);
  const queryClient = useQueryClient();
  const detailQuery = useQuery({
    queryKey: ["failed-inbox-detail", id],
    queryFn: async ({ signal }) => {
      const result = await api<Detail>(`/failed-inbox/${id}`, { signal });
      setSelected((current) => {
        if (!id || !current.has(id)) return current;
        const next = new Set(current);
        next.delete(id);
        return next;
      });
      void queryClient.invalidateQueries({ queryKey: ["failed-inbox"] });
      return result;
    },
    enabled: !!id,
  });
  const listQuery = useInfiniteQuery({
    queryKey: ["failed-inbox", q, status],
    queryFn: ({ pageParam, signal }) =>
      api<PageData>(`/failed-inbox${query({ q, status, page: pageParam, limit: PAGE_SIZE })}`, {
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
  } = listQuery;
  const [actionError, setActionError] = useState<unknown>();
  const error = queryError ?? actionError;
  const setError = setActionError;
  const detail = detailQuery.data;
  const detailError = detailQuery.error;
  const data = useMemo(
    () => ({ items: queryData?.pages.flatMap((page) => page.items) ?? [] }),
    [queryData],
  );
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual manages measured DOM state.
  const virtualizer = useVirtualizer({
    count: hasNextPage ? data.items.length + 1 : data.items.length,
    getScrollElement: () => tableWrapRef.current,
    estimateSize: () => 84,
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

  async function update(item: FailedInboxItem, next: "unread" | "read" | "archived") {
    try {
      await api(`/failed-inbox/${item.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: next }),
      });
      setSelected((current) => {
        const nextSelection = new Set(current);
        nextSelection.delete(item.id);
        return nextSelection;
      });
      await queryClient.invalidateQueries({ queryKey: ["failed-inbox"] });
      queryClient.setQueryData<Detail>(["failed-inbox-detail", id], (current) =>
        current?.id === item.id ? { ...current, status: next } : current,
      );
    } catch (value) {
      setError(value);
    }
  }
  async function remove(item: FailedInboxItem) {
    if (!confirm(`Permanently delete failed message to ${item.rcptTo}?`)) return;
    try {
      await api(`/failed-inbox/${item.id}`, { method: "DELETE" });
      setSelected((current) => {
        const next = new Set(current);
        next.delete(item.id);
        return next;
      });
      queryClient.removeQueries({ queryKey: ["failed-inbox-detail", item.id] });
      if (id === item.id) void navigate("/failed-inbox");
      await queryClient.invalidateQueries({ queryKey: ["failed-inbox"] });
    } catch (value) {
      setError(value);
    }
  }
  function toggleAll() {
    const allSelected = data.items.length > 0 && data.items.every((item) => selected.has(item.id));
    setSelected(allSelected ? new Set() : new Set(data.items.map((item) => item.id)));
  }
  async function bulkMutate(ids: string[], request: (id: string) => Promise<unknown>) {
    setError(undefined);
    const results = await Promise.allSettled(ids.map(request));
    const succeeded = new Set(ids.filter((_, index) => results[index]?.status === "fulfilled"));
    setSelected((current) => new Set([...current].filter((itemId) => !succeeded.has(itemId))));
    await queryClient.invalidateQueries({ queryKey: ["failed-inbox"] });
    const failures = results.filter((result) => result.status === "rejected");
    if (failures.length) {
      const reason: unknown = failures[0]!.reason;
      setError(
        new Error(
          `${failures.length} of ${ids.length} failed messages could not be updated. ${reason instanceof Error ? reason.message : "Please retry."}`,
        ),
      );
    }
    return succeeded;
  }
  async function bulkUpdate(next: "unread" | "read" | "archived") {
    const ids = [...selected];
    if (!ids.length) return;
    await bulkMutate(ids, (itemId) =>
      api(`/failed-inbox/${itemId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: next }),
      }),
    );
  }
  async function bulkDelete() {
    const ids = [...selected];
    if (!ids.length || !confirm(`Permanently delete ${ids.length} failed messages?`)) return;
    const deleted = await bulkMutate(ids, (itemId) =>
      api(`/failed-inbox/${itemId}`, { method: "DELETE" }),
    );
    for (const itemId of deleted) {
      queryClient.removeQueries({ queryKey: ["failed-inbox-detail", itemId] });
    }
  }
  return (
    <section className="page virtual-list-page virtual-table-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Delivery recovery</p>
          <h1>Failed Inbox</h1>
        </div>
      </header>
      <div className="toolbar">
        <div className="tabs">
          {["unread", "read", "archived"].map((value) => (
            <button
              type="button"
              key={value}
              className={status === value ? "active" : ""}
              onClick={() => {
                setStatus(value);
                setSelected(new Set());
              }}
            >
              {value[0]?.toUpperCase()}
              {value.slice(1)}
            </button>
          ))}
        </div>
        {selected.size > 0 ? (
          <div className="bulk-actions">
            <span className="bulk-count">{selected.size} selected</span>
            {status === "archived" ? (
              <button
                type="button"
                className="button ghost"
                onClick={() => void bulkUpdate("read")}
              >
                <ArchiveRestore size={16} />
                Restore
              </button>
            ) : (
              <button
                type="button"
                className="button ghost"
                onClick={() => void bulkUpdate("archived")}
              >
                <Archive size={16} />
                Archive
              </button>
            )}
            <button
              type="button"
              className="button ghost"
              onClick={() => void bulkUpdate(status === "unread" ? "read" : "unread")}
            >
              {status === "unread" ? <MailOpen size={16} /> : <Mail size={16} />}
              Mark {status === "unread" ? "read" : "unread"}
            </button>
            <button
              type="button"
              className="button ghost danger-text"
              onClick={() => void bulkDelete()}
            >
              <Trash2 size={16} />
              Delete permanently
            </button>
          </div>
        ) : null}
        <SearchBox
          value={q}
          onChange={(value) => {
            setQ(value);
            setSelected(new Set());
          }}
          placeholder="Search failed messages"
        />
      </div>
      {error ? <ErrorNotice error={error} /> : null}
      {isPending && !queryData ? <Loading /> : null}
      {queryData && data.items.length === 0 ? (
        <EmptyState
          title="No failed messages"
          detail={`There are no ${status} delivery failures.`}
        />
      ) : null}
      {queryData && data.items.length > 0 ? (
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
            <table className="failed-inbox-table">
              <thead>
                <tr>
                  <th className="select-cell">
                    <input
                      type="checkbox"
                      checked={
                        !!data.items.length && data.items.every((item) => selected.has(item.id))
                      }
                      onChange={toggleAll}
                      aria-label="Select all"
                    />
                  </th>
                  <th>Received</th>
                  <th>Recipient</th>
                  <th>From / subject</th>
                  <th>Failed destinations</th>
                  <th>Error</th>
                  <th>Size</th>
                  <th />
                </tr>
              </thead>
              <tbody style={{ height: `${virtualizer.getTotalSize()}px` }}>
                {virtualItems.map((virtualRow) => {
                  if (virtualRow.index >= data.items.length) {
                    return (
                      <tr
                        key={virtualRow.key}
                        role="row"
                        data-index={virtualRow.index}
                        style={{ transform: `translateY(${virtualRow.start}px)` }}
                        ref={virtualizer.measureElement}
                      >
                        <td colSpan={8}>{isFetchingNextPage ? "Loading more…" : ""}</td>
                      </tr>
                    );
                  }
                  const item = data.items[virtualRow.index]!;
                  return (
                    <tr
                      key={virtualRow.key}
                      role="row"
                      data-index={virtualRow.index}
                      ref={virtualizer.measureElement}
                      style={{ transform: `translateY(${virtualRow.start}px)` }}
                      data-id={item.id}
                      className={selected.has(item.id) ? "selected" : ""}
                    >
                      <td className="select-cell">
                        <input
                          type="checkbox"
                          checked={selected.has(item.id)}
                          onChange={() => click(item.id)}
                          onMouseDown={(event) => arm(event, item.id)}
                          aria-label={`Select ${item.rcptTo}`}
                        />
                      </td>
                      <td>{formatDate(item.receivedAt)}</td>
                      <td>
                        <button
                          type="button"
                          className="link"
                          onClick={() => {
                            setLoadExternalImages(false);
                            void navigate(`/failed-inbox/${item.id}`);
                          }}
                        >
                          {item.rcptTo}
                        </button>
                      </td>
                      <td>
                        <strong>{item.headerFrom ?? item.mailFrom ?? "Unknown"}</strong>
                        <small>{item.subject ?? "No subject"}</small>
                      </td>
                      <td>
                        <div className="badge-stack">
                          {item.failedDestinations.map((destination) => (
                            <Badge key={destination.destinationId} tone="danger">
                              {destination.email}
                            </Badge>
                          ))}
                        </div>
                      </td>
                      <td>{item.errorSummary ?? "Forward failed"}</td>
                      <td>{formatBytes(item.rawSize)}</td>
                      <td>
                        <div className="row-actions">
                          <IconButton
                            label={item.status === "unread" ? "Mark read" : "Mark unread"}
                            onClick={() =>
                              void update(item, item.status === "unread" ? "read" : "unread")
                            }
                          >
                            {item.status === "unread" ? <MailOpen size={16} /> : <Mail size={16} />}
                          </IconButton>
                          <IconButton
                            label={item.status === "archived" ? "Restore" : "Archive"}
                            onClick={() =>
                              void update(item, item.status === "archived" ? "read" : "archived")
                            }
                          >
                            {item.status === "archived" ? (
                              <ArchiveRestore size={16} />
                            ) : (
                              <Archive size={16} />
                            )}
                          </IconButton>
                          <IconButton label="Delete permanently" onClick={() => remove(item)}>
                            <Trash2 size={16} />
                          </IconButton>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {queryError && queryData && hasNextPage ? (
            <button type="button" className="button secondary" onClick={() => void fetchNextPage()}>
              Retry loading more
            </button>
          ) : null}
        </>
      ) : null}
      {id ? (
        <Dialog
          title="Failed message"
          wide
          onClose={() => {
            setLoadExternalImages(false);
            void navigate("/failed-inbox");
          }}
        >
          {detailError ? (
            <ErrorNotice error={detailError} />
          ) : detail ? (
            <div className="message-detail">
              <div className="message-detail-actions">
                {detail.body.hasExternalImages ? (
                  <label className="toggle-control">
                    <input
                      type="checkbox"
                      checked={loadExternalImages}
                      onChange={(event) => setLoadExternalImages(event.target.checked)}
                    />
                    <Image size={16} />
                    Load external images
                  </label>
                ) : null}
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => download(`/api/failed-inbox/${detail.id}/raw`).catch(setError)}
                >
                  <Download size={17} />
                  Download raw MIME
                </button>
              </div>
              <div className="message-meta">
                <div>
                  <span>Recipient</span>
                  <strong>{detail.rcptTo}</strong>
                </div>
                <div>
                  <span>From</span>
                  <strong>{detail.headerFrom ?? detail.mailFrom ?? "Unknown"}</strong>
                </div>
                <div>
                  <span>Subject</span>
                  <strong>{detail.subject ?? "No subject"}</strong>
                </div>
                <div>
                  <span>Received</span>
                  <strong>{formatDate(detail.receivedAt)}</strong>
                </div>
              </div>
              <div className="failed-list">
                {detail.failedDestinations.map((destination) => (
                  <div key={destination.destinationId}>
                    <strong>{destination.email}</strong>
                    <span>
                      {destination.errorCode}: {destination.errorMessage}
                    </span>
                  </div>
                ))}
              </div>
              <div className="message-body">{renderMessageBody(detail, loadExternalImages)}</div>
              {detail.body.attachments.length ? (
                <section className="attachments" aria-label="Attachments">
                  <div className="attachments-heading">
                    <h2>Attachments</h2>
                    <span>{detail.body.attachments.length}</span>
                  </div>
                  <div className="attachment-list">
                    {detail.body.attachments.map((attachment) => (
                      <div className="attachment-item" key={attachment.index}>
                        <Paperclip size={17} />
                        <div>
                          <strong>{attachment.filename}</strong>
                          <small>
                            {attachment.mimeType} · {formatBytes(attachment.size)}
                            {attachment.related ? " · Inline" : ""}
                          </small>
                        </div>
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={`Download ${attachment.filename}`}
                          title={`Download ${attachment.filename}`}
                          onClick={() =>
                            download(
                              `/api/failed-inbox/${detail.id}/attachments/${attachment.index}`,
                            ).catch(setError)
                          }
                        >
                          <Download size={16} />
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
              <details>
                <summary>Raw headers</summary>
                <dl className="headers">
                  {detail.body.headers.map((header, index) => (
                    <div key={`${header.key}-${index}`}>
                      <dt>{header.key}</dt>
                      <dd>{header.value}</dd>
                    </div>
                  ))}
                </dl>
              </details>
              <footer className="dialog-actions">
                <button type="button" className="button danger" onClick={() => remove(detail)}>
                  <Trash2 size={17} />
                  Delete
                </button>
              </footer>
            </div>
          ) : (
            <Loading />
          )}
        </Dialog>
      ) : null}
    </section>
  );
}
function renderMessageBody(detail: Detail, loadExternalImages: boolean) {
  if (detail.body.html) {
    return (
      <iframe
        title="Sanitized email body"
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        srcDoc={emailPreviewDocument(detail.body.html, loadExternalImages)}
      />
    );
  }
  if (detail.body.text) return <pre>{detail.body.text}</pre>;
  return <EmptyState title="No readable body" detail="Download the raw message to inspect it." />;
}

function emailPreviewDocument(body: string, loadExternalImages: boolean): string {
  let previewBody = body;
  if (loadExternalImages) {
    const document = new DOMParser().parseFromString(body, "text/html");
    for (const image of document.querySelectorAll("img[data-external-src]")) {
      const source = image.getAttribute("data-external-src");
      if (!source) continue;
      image.setAttribute("src", source);
      image.setAttribute("referrerpolicy", "no-referrer");
      image.removeAttribute("data-external-src");
    }
    previewBody = document.body.innerHTML;
  }
  return `<!doctype html><html><head><base target="_blank"><style>${EMAIL_PREVIEW_CSS}</style></head><body>${previewBody}</body></html>`;
}

const EMAIL_PREVIEW_CSS = `
  :root { color-scheme: light; }
  html { background: #f6f8f7; }
  body {
    box-sizing: border-box;
    max-width: 840px;
    min-height: 100%;
    margin: 0 auto;
    padding: 24px;
    background: #fff;
    color: #17211b;
    font: 14px/1.6 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    overflow-wrap: anywhere;
  }
  img { max-width: 100%; height: auto; }
  table { max-width: 100%; border-collapse: collapse; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; }
  a { color: #176b45; }
`;
