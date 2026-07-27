import type { ReceiveLog } from "@maskly/shared";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { Fragment, useCallback, useEffect, useState } from "react";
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

type PageData = { items: ReceiveLog[]; page: number; totalPages: number };
export function LogsPage() {
  const [data, setData] = useState<PageData | null>(null);
  const [error, setError] = useState<unknown>();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await api(`/logs${query({ q, page })}`));
    } catch (value) {
      setError(value);
    }
  }, [q, page]);
  useEffect(() => {
    void load();
  }, [load]);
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
      {!data ? (
        <Loading />
      ) : !data.items.length ? (
        <EmptyState
          title="No receive logs"
          detail="Messages processed by the email worker will appear here."
        />
      ) : (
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
                        {log.aliasStatus === "unregistered" ? (
                          <button
                            type="button"
                            className="mini-action"
                            onClick={() =>
                              navigator.clipboard.writeText(log.rcptTo.split("@")[0] ?? "")
                            }
                          >
                            <Plus size={13} />
                            Copy local part
                          </button>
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
      )}
    </section>
  );
}
