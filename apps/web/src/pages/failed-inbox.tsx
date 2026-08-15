import type { FailedInboxItem } from "@maskly/shared";
import { Archive, Download, Image, Mail, MailOpen, Paperclip, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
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
  Pagination,
  SearchBox,
} from "../components.js";

type PageData = { items: FailedInboxItem[]; page: number; totalPages: number };
type Detail = FailedInboxItem & {
  body: {
    text: string | null;
    html: string | null;
    hasExternalImages: boolean;
    attachments: Array<{
      index: number;
      filename: string;
      mimeType: string;
      size: number;
      disposition: "attachment" | "inline" | null;
      related: boolean;
    }>;
    headers: Array<{ key: string; value: string }>;
  };
};
export function FailedInboxPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<PageData | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<unknown>();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("unread");
  const [page, setPage] = useState(1);
  const [loadExternalImages, setLoadExternalImages] = useState(false);
  const load = useCallback(async () => {
    try {
      setData(await api(`/failed-inbox${query({ q, status, page })}`));
    } catch (value) {
      setError(value);
    }
  }, [q, status, page]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    setLoadExternalImages(false);
    if (id) api<Detail>(`/failed-inbox/${id}`).then(setDetail).catch(setError);
    else setDetail(null);
  }, [id]);
  async function update(item: FailedInboxItem, next: "unread" | "read" | "archived") {
    try {
      await api(`/failed-inbox/${item.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: next }),
      });
      await load();
      if (detail?.id === item.id) setDetail({ ...detail, status: next });
    } catch (value) {
      setError(value);
    }
  }
  async function remove(item: FailedInboxItem) {
    if (!confirm(`Permanently delete failed message to ${item.rcptTo}?`)) return;
    try {
      await api(`/failed-inbox/${item.id}`, { method: "DELETE" });
      if (id === item.id) void navigate("/failed-inbox");
      await load();
    } catch (value) {
      setError(value);
    }
  }
  return (
    <section className="page">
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
                setPage(1);
              }}
            >
              {value[0]?.toUpperCase()}
              {value.slice(1)}
            </button>
          ))}
        </div>
        <SearchBox
          value={q}
          onChange={(value) => {
            setQ(value);
            setPage(1);
          }}
          placeholder="Search failed messages"
        />
      </div>
      {error ? <ErrorNotice error={error} /> : null}
      {!data ? (
        <Loading />
      ) : !data.items.length ? (
        <EmptyState
          title="No failed messages"
          detail={`There are no ${status} delivery failures.`}
        />
      ) : (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Received</th>
                  <th>Recipient</th>
                  <th>From / subject</th>
                  <th>Failed destinations</th>
                  <th>Error</th>
                  <th>Size</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.items.map((item) => (
                  <tr key={item.id} className={item.status === "unread" ? "unread-row" : ""}>
                    <td>{formatDate(item.receivedAt)}</td>
                    <td>
                      <button
                        type="button"
                        className="link"
                        onClick={() => navigate(`/failed-inbox/${item.id}`)}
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
                          onClick={() => update(item, item.status === "unread" ? "read" : "unread")}
                        >
                          {item.status === "unread" ? <MailOpen size={16} /> : <Mail size={16} />}
                        </IconButton>
                        <IconButton label="Archive" onClick={() => update(item, "archived")}>
                          <Archive size={16} />
                        </IconButton>
                        <IconButton label="Delete permanently" onClick={() => remove(item)}>
                          <Trash2 size={16} />
                        </IconButton>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={data.page} totalPages={data.totalPages} onPage={setPage} />
        </>
      )}
      {id ? (
        <Dialog title="Failed message" wide onClose={() => navigate("/failed-inbox")}>
          {!detail ? (
            <Loading />
          ) : (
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
              <div className="message-body">
                {detail.body.html ? (
                  <iframe
                    title="Sanitized email body"
                    sandbox="allow-popups allow-popups-to-escape-sandbox"
                    srcDoc={emailPreviewDocument(detail.body.html, loadExternalImages)}
                  />
                ) : detail.body.text ? (
                  <pre>{detail.body.text}</pre>
                ) : (
                  <EmptyState
                    title="No readable body"
                    detail="Download the raw message to inspect it."
                  />
                )}
              </div>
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
          )}
        </Dialog>
      ) : null}
    </section>
  );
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
