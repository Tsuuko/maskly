import type { ReceiveLog } from "@maskly/shared";
import { Ban, Check, ChevronDown, ChevronRight, Plus } from "lucide-react";
import { Fragment, useState } from "react";
import { api, query } from "../api.js";
import {
  Badge,
  EmptyState,
  ErrorNotice,
  formatDate,
  IconButton,
  Loading,
  Pagination,
  SearchBox,
} from "../components.js";
import { AliasDialog } from "./aliases.js";
import { useApi } from "../use-api.js";

type PageData = { items: ReceiveLog[]; page: number; totalPages: number };
export function LogsPage() {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const { data, error, load } = useApi<PageData>(`/logs${query({ q, page })}`);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<Record<string, true>>({});
  const [creating, setCreating] = useState<ReceiveLog | null>(null);
  async function blockRecipient(log: ReceiveLog) {
    await api("/logs/blocked-recipient", {
      method: "POST",
      body: JSON.stringify({ rcptTo: log.rcptTo }),
    });
    setBlocked((current) => ({ ...current, [log.id]: true }));
    await load();
  }
  return (
    <section className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Delivery history</p>
          <h1>Receive Logs</h1>
        </div>
      </header>
      <div className="toolbar">
        <SearchBox
          value={q}
          onChange={(value) => {
            setQ(value);
            setPage(1);
          }}
          placeholder="Search recipient, sender, subject"
        />
      </div>
      {error ? <ErrorNotice error={error} /> : null}
      {data ? (
        data.items.length ? (
          <>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th />
                    <th>Received</th>
                    <th>Recipient</th>
                    <th>From / subject</th>
                    <th>Alias</th>
                    <th>Route</th>
                    <th>Result</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((log) => (
                    <Fragment key={log.id}>
                      <tr>
                        <td>
                          <IconButton
                            label="Toggle delivery details"
                            onClick={() => setExpanded(expanded === log.id ? null : log.id)}
                          >
                            {expanded === log.id ? (
                              <ChevronDown size={16} />
                            ) : (
                              <ChevronRight size={16} />
                            )}
                          </IconButton>
                        </td>
                        <td>{formatDate(log.receivedAt)}</td>
                        <td>
                          <strong>{log.rcptTo}</strong>
                          {log.aliasStatus === "unregistered" && log.currentAliasStatus === null ? (
                            <button
                              type="button"
                              className="mini-action"
                              title="Open create-alias dialog with this address pre-filled (manual mode)"
                              onClick={() => setCreating(log)}
                            >
                              <Plus size={13} />
                              Create alias
                            </button>
                          ) : null}
                          {log.aliasStatus === "unregistered" && log.currentAliasStatus === null ? (
                            blocked[log.id] ? (
                              <span className="mini-action">
                                <Check size={13} />
                                Blocked
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="mini-action"
                                title="Reject future mail to this address"
                                onClick={() => {
                                  if (!confirm(`Block future mail to ${log.rcptTo}?`)) return;
                                  void blockRecipient(log);
                                }}
                              >
                                <Ban size={13} />
                                Block recipient
                              </button>
                            )
                          ) : null}
                        </td>
                        <td>
                          <strong>{log.headerFrom ?? log.mailFrom ?? "Unknown"}</strong>
                          <small>{log.subject ?? "No subject"}</small>
                        </td>
                        <td>
                          <Badge
                            tone={
                              log.aliasStatus === "registered"
                                ? "success"
                                : log.aliasStatus === "unregistered"
                                  ? "warning"
                                  : "danger"
                            }
                          >
                            {log.aliasStatus}
                          </Badge>
                        </td>
                        <td>{log.routeType}</td>
                        <td>
                          <Badge
                            tone={
                              log.result.includes("forwarded")
                                ? "success"
                                : log.result === "partial_failed"
                                  ? "warning"
                                  : "danger"
                            }
                          >
                            {log.result}
                          </Badge>
                        </td>
                      </tr>
                      {expanded === log.id ? (
                        <tr className="expanded-row">
                          <td colSpan={7}>
                            <div className="delivery-list">
                              {log.deliveryResults.length ? (
                                log.deliveryResults.map((delivery) => (
                                  <div key={delivery.destinationId}>
                                    <span>{delivery.email}</span>
                                    <Badge
                                      tone={delivery.result === "forwarded" ? "success" : "danger"}
                                    >
                                      {delivery.result}
                                    </Badge>
                                    <small>{delivery.errorMessage}</small>
                                  </div>
                                ))
                              ) : (
                                <span>No destination attempts. {log.errorReason}</span>
                              )}
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page} totalPages={data.totalPages} onPage={setPage} />
          </>
        ) : (
          <EmptyState
            title="No receive logs"
            detail="Messages processed by the email worker will appear here."
          />
        )
      ) : (
        <Loading />
      )}
      {creating ? (
        <AliasDialog
          alias={null}
          initialMode="manual"
          initialLocalPart={creating.rcptTo.split("@")[0] ?? ""}
          initialDomain={creating.rcptTo.split("@")[1] ?? ""}
          onClose={() => setCreating(null)}
          onSaved={async () => {
            setCreating(null);
            await load();
          }}
        />
      ) : null}
    </section>
  );
}
