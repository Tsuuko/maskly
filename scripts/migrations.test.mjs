import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const directory = new URL("../migrations/", import.meta.url);
const migrations = readdirSync(directory)
  .filter((name) => name.endsWith(".sql"))
  .sort();

function apply(db, names) {
  for (const name of names) {
    db.exec("BEGIN");
    db.exec(readFileSync(new URL(name, directory), "utf8"));
    db.exec("COMMIT");
  }
}

test("all migrations apply to an empty database", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON");
    apply(db, migrations);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM settings").get().count, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM aliases").get().count, 0);
    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
      .all()
      .map((row) => row.name);
    assert.equal(indexes.includes("idx_receive_logs_received_at"), false);
    assert.equal(indexes.includes("idx_domains_domain"), false);
    assert.equal(indexes.includes("idx_receive_logs_cursor"), true);
    assert.equal(indexes.includes("idx_receive_logs_alias_id"), true);
    assert.equal(indexes.includes("idx_failed_inbox_receive_log_id"), true);
    assert.equal(indexes.includes("idx_failed_inbox_alias_id"), true);
  } finally {
    db.close();
  }
});

test("migrations enforce alias and destination foreign keys", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON");
    apply(db, migrations);
    db.exec(`
      INSERT INTO destinations(id, email, status, last_synced_at)
        VALUES ('d', 'owner@example.com', 'verified', '2026-01-01');
      INSERT INTO domains(id, domain, is_default)
        VALUES ('dom', 'example.com', 1);
      INSERT INTO aliases(id, local_part, domain, generation_mode)
        VALUES ('a', 'shop', 'example.com', 'manual');
      INSERT INTO alias_destinations(alias_id, destination_id) VALUES ('a', 'd');
      INSERT INTO receive_logs(id, alias_id, rcpt_to, alias_status, route_type, result)
        VALUES ('l', 'a', 'shop@example.com', 'registered', 'alias', 'failed'),
               ('unregistered', NULL, 'unknown@example.com', 'unregistered', 'reject', 'rejected');
      INSERT INTO failed_inbox_items(id, receive_log_id, alias_id, received_at, rcpt_to,
        alias_status, route_type, failed_destinations, r2_key)
        VALUES ('f', 'l', 'a', '2026-01-01', 'shop@example.com', 'registered', 'alias', '[]', 'f.eml');
    `);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(
      db.prepare("SELECT local_part FROM aliases WHERE id = 'a'").get().local_part,
      "shop",
    );
  } finally {
    db.close();
  }
});
