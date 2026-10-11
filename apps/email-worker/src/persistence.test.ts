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
        subject: "【A\u200dpple】\u202epa\u202c\u2069\u2066\u202elp\u202c\u2069e",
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
          subject_search: kind === "rejection" ? null : expect.stringContaining("apple"),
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
