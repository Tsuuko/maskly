import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { deliver } from "./delivery.js";
import { saveRejection, saveResult, saveSenderRejection } from "./persistence.js";
import type { RoutingDecision } from "./types.js";

it.each(["rejection", "sender rejection", "delivery"])(
  "persists %s log fields and defaults",
  async (kind) => {
    const sqlite = new DatabaseSync(":memory:");
    try {
      const directory = new URL("../../../migrations/", import.meta.url);
      for (const file of readdirSync(directory)
        .filter((name) => name.endsWith(".sql"))
        .sort()) {
        sqlite.exec(readFileSync(new URL(file, directory), "utf8"));
      }
      const db = {
        prepare: (sql: string) => ({
          bind: (...values: Array<string | number | null>) => ({
            run: async () => sqlite.prepare(sql).run(...values),
          }),
        }),
        batch: async (statements: Array<{ run: () => Promise<unknown> }>) =>
          Promise.all(statements.map((statement) => statement.run())),
      } as unknown as D1Database;
      const route: RoutingDecision = {
        aliasId: null,
        aliasStatus: "unregistered",
        routeType: "reject",
        destinations: [],
        rejectReason: "DOMAIN_NOT_ACCEPTED",
      };
      const message = {
        receivedAt: "2026-08-01T00:00:00.000Z",
        rcptTo: "alias@example.com",
        mailFrom: "sender@example.com",
        headerFrom: "header@example.com",
        subject: "Test subject",
        messageId: "<test@example.com>",
        rawSize: 0,
      };
      const delivery = await deliver(
        { forward: async () => undefined },
        [{ id: "dst_main", email: "main@example.com" }],
        "catch_all",
      );
      if (kind === "rejection") await saveRejection(db, route, message);
      else if (kind === "sender rejection")
        await saveSenderRejection(db, route, message, "SUBJECT_BLOCKED");
      else {
        await saveResult(
          { DB: db, FAILED_MAILS: {} as R2Bucket },
          null,
          { ...route, routeType: "catch_all", rejectReason: null },
          message,
          delivery,
        );
      }
      expect(sqlite.prepare("SELECT * FROM receive_logs").all()).toEqual([
        {
          id: expect.stringMatching(/^log_/),
          received_at: kind === "rejection" ? expect.any(String) : message.receivedAt,
          alias_id: null,
          rcpt_to: message.rcptTo,
          alias_status: "unregistered",
          route_type: kind === "delivery" ? "catch_all" : "reject",
          result: kind === "delivery" ? "catch_all_forwarded" : "rejected",
          mail_from: message.mailFrom,
          header_from: kind === "rejection" ? null : message.headerFrom,
          subject: kind === "rejection" ? null : message.subject,
          message_id: kind === "rejection" ? null : message.messageId,
          raw_size: kind === "rejection" ? null : message.rawSize,
          delivery_results: kind === "delivery" ? JSON.stringify(delivery.results) : "[]",
          error_reason:
            kind === "delivery"
              ? null
              : kind === "rejection"
                ? "DOMAIN_NOT_ACCEPTED"
                : "SUBJECT_BLOCKED",
        },
      ]);
    } finally {
      sqlite.close();
    }
  },
);

it("does not rewind alias timestamps when an older delivery saves last", async () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    const directory = new URL("../../../migrations/", import.meta.url);
    for (const file of readdirSync(directory)
      .filter((name) => name.endsWith(".sql"))
      .sort()) {
      sqlite.exec(readFileSync(new URL(file, directory), "utf8"));
    }
    sqlite
      .prepare(
        "INSERT INTO aliases (id, local_part, domain, generation_mode, status, created_at, updated_at) VALUES (?, ?, ?, 'manual', 'active', ?, ?)",
      )
      .run("als_1", "shop", "example.com", "2026-08-01T00:00:00.000Z", "2026-08-01T00:00:00.000Z");
    const db = {
      prepare: (sql: string) => ({
        bind: (...values: Array<string | number | null>) => ({
          run: async () => sqlite.prepare(sql).run(...values),
        }),
      }),
      batch: async (statements: Array<{ run: () => Promise<unknown> }>) =>
        Promise.all(statements.map((statement) => statement.run())),
    } as unknown as D1Database;
    const route: RoutingDecision = {
      aliasId: "als_1",
      aliasStatus: "registered",
      routeType: "alias",
      destinations: [],
      rejectReason: null,
    };
    const delivery = await deliver(
      { forward: async () => undefined },
      [{ id: "dst_main", email: "main@example.com" }],
      "alias",
    );
    const base = {
      rcptTo: "shop@example.com",
      mailFrom: "sender@example.com",
      headerFrom: "header@example.com",
      subject: "Test",
      messageId: "<test@example.com>",
      rawSize: 0,
    };
    await saveResult(
      { DB: db, FAILED_MAILS: {} as R2Bucket },
      null,
      route,
      { ...base, receivedAt: "2026-08-01T00:00:10.000Z" },
      delivery,
    );
    await saveResult(
      { DB: db, FAILED_MAILS: {} as R2Bucket },
      null,
      route,
      { ...base, receivedAt: "2026-08-01T00:00:05.000Z" },
      delivery,
    );
    expect(
      sqlite
        .prepare("SELECT receive_count, last_received_at, updated_at FROM aliases WHERE id = ?")
        .get("als_1"),
    ).toEqual({
      receive_count: 2,
      last_received_at: "2026-08-01T00:00:10.000Z",
      updated_at: "2026-08-01T00:00:10.000Z",
    });
  } finally {
    sqlite.close();
  }
});
