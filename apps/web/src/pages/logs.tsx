import type { ReceiveLog } from "@maskly/shared";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Ban, ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, query } from "../api.js";
import {
  Badge,
  EmptyState,
  ErrorNotice,
  formatDate,
  IconButton,
  Loading,
  SearchBox,
} from "../components.js";
import { AliasDialog } from "./aliases.js";

const PAGE_SIZE = 100;
type PageData = { items: ReceiveLog[]; nextCursor: string | null };

export function LogsPage() {
  const [q, setQ] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [blocking, setBlocking] = useState<string | null>(null);
  const [creating, setCreating] = useState<ReceiveLog | null>(null);
  const [actionError, setActionError] = useState<unknown>();
  const queryClient = useQueryClient();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const logsQuery = useInfiniteQuery({
    queryKey: ["receive-logs", q],
    queryFn: ({ pageParam, signal }) =>
      api<PageData>(`/logs${query({ q, cursor: pageParam, limit: PAGE_SIZE })}`, { signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
  const { data, error, fetchNextPage, hasNextPage, isFetchingNextPage, isPending } = logsQuery;
  const logs = useMemo(() => data?.pages.flatMap((page) => page.items) ?? [], [data]);
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual manages measured DOM state.
  const virtualizer = useVirtualizer({
    count: hasNextPage ? logs.length + 1 : logs.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 84,
    getItemKey: (index) => logs[index]?.id ?? `loading-${index}`,
    overscan: 8,
  });
  const virtualItems = virtualizer.getVirtualItems();

  useEffect(() => {
    setExpanded(null);
    setActionError(undefined);
  }, [q]);

  useEffect(() => {
    virtualizer.measure();
  }, [expanded, virtualizer]);

  useEffect(() => {
    const lastItem = virtualItems.at(-1);
    if (
      !lastItem ||
      error ||
      !hasNextPage ||
      isFetchingNextPage ||
      logs.length === 0 ||
      lastItem.index < logs.length - 8
    ) {
      return;
    }
    void fetchNextPage();
  }, [error, fetchNextPage, hasNextPage, isFetchingNextPage, logs.length, virtualItems]);

  async function blockRecipient(log: ReceiveLog) {
    setBlocking(log.id);
    setActionError(undefined);
    try {
      await api("/logs/blocked-recipient", {
        method: "POST",
        body: JSON.stringify({ rcptTo: log.rcptTo }),
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["receive-logs"] }),
        queryClient.invalidateQueries({ queryKey: ["aliases"] }),
      ]);
    } catch (value) {
      setActionError(value);
    } finally {
      setBlocking(null);
    }
  }

  return (
    <section className="page logs-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Delivery history</p>
          <h1>Receive Logs</h1>
        </div>
      </header>
      <div className="toolbar">
        <SearchBox value={q} onChange={setQ} placeholder="Search recipient, sender, subject" />
      </div>
      {actionError ? <ErrorNotice error={actionError} /> : null}
      {error ? <ErrorNotice error={error} /> : null}
      {isPending ? <Loading /> : null}
      {!isPending && data ? (
        logs.length ? (
          <div className="logs-scroll" ref={scrollRef}>
            <div className="logs-table" role="table" aria-label="Receive logs">
              <div className="logs-header logs-grid" role="row">
                <div className="logs-cell" role="columnheader" aria-label="Expand" />
                <div className="logs-cell" role="columnheader">
                  Received
                </div>
                <div className="logs-cell" role="columnheader">
                  Recipient
                </div>
                <div className="logs-cell" role="columnheader">
                  From / subject
                </div>
                <div className="logs-cell" role="columnheader">
                  Alias
                </div>
                <div className="logs-cell" role="columnheader">
                  Route
                </div>
                <div className="logs-cell" role="columnheader">
                  Result
                </div>
              </div>
              <div
                className="logs-body"
                role="rowgroup"
                style={{ height: `${virtualizer.getTotalSize()}px` }}
              >
                {virtualItems.map((virtualRow) => {
                  if (virtualRow.index >= logs.length) {
                    return (
                      <div
                        key={virtualRow.key}
                        data-index={virtualRow.index}
                        ref={virtualizer.measureElement}
                        className="logs-virtual-row logs-load-row"
                        role="presentation"
                        style={{ transform: `translateY(${virtualRow.start}px)` }}
                      >
                        {isFetchingNextPage ? "Loading more…" : ""}
                      </div>
                    );
                  }
                  const log = logs[virtualRow.index]!;
                  return (
                    <div
                      key={virtualRow.key}
                      data-index={virtualRow.index}
                      ref={virtualizer.measureElement}
                      className="logs-virtual-row"
                      role="presentation"
                      style={{ transform: `translateY(${virtualRow.start}px)` }}
                    >
                      <div className="logs-grid logs-row" role="row">
                        <div className="logs-cell logs-expand-cell" role="cell">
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
                        </div>
                        <div className="logs-cell" role="cell">
                          {formatDate(log.receivedAt)}
                        </div>
                        <div className="logs-cell" role="cell">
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
                            blocking === log.id ? (
                              <span className="mini-action">Blocking…</span>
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
                        </div>
                        <div className="logs-cell" role="cell">
                          <strong>{log.headerFrom ?? log.mailFrom ?? "Unknown"}</strong>
                          <small>{log.subject ?? "No subject"}</small>
                        </div>
                        <div className="logs-cell" role="cell">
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
                        </div>
                        <div className="logs-cell" role="cell">
                          {log.routeType}
                        </div>
                        <div className="logs-cell" role="cell">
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
                        </div>
                      </div>
                      {expanded === log.id ? (
                        <div className="logs-expanded-row">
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
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          <EmptyState
            title="No receive logs"
            detail="Messages processed by the email worker will appear here."
          />
        )
      ) : null}
      {error && data && hasNextPage ? (
        <button type="button" className="button secondary" onClick={() => void fetchNextPage()}>
          Retry loading more
        </button>
      ) : null}
      {creating ? (
        <AliasDialog
          alias={null}
          initialMode="manual"
          initialLocalPart={creating.rcptTo.split("@")[0] ?? ""}
          initialDomain={creating.rcptTo.split("@")[1] ?? ""}
          onClose={() => setCreating(null)}
          onSaved={async () => {
            await Promise.all([
              queryClient.invalidateQueries({ queryKey: ["receive-logs"] }),
              queryClient.invalidateQueries({ queryKey: ["aliases"] }),
              queryClient.invalidateQueries({ queryKey: ["numbering"] }),
            ]);
          }}
        />
      ) : null}
    </section>
  );
}
