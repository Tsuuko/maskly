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

test("migrations preserve alias relationships with foreign keys enabled", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON");
    apply(
      db,
      migrations.filter((name) => name < "0005"),
    );
    db.exec(`
      INSERT INTO destinations(id, email, status, last_synced_at)
        VALUES ('d', 'owner@example.com', 'verified', '2026-01-01');
      INSERT INTO aliases(id, local_part, generation_mode) VALUES ('a', 'shop', 'manual');
      INSERT INTO alias_destinations(alias_id, destination_id) VALUES ('a', 'd');
      INSERT INTO receive_logs(id, alias_id, rcpt_to, alias_status, route_type, result)
        VALUES ('l', 'a', 'shop@example.com', 'registered', 'alias', 'failed'),
               ('unregistered', NULL, 'unknown@example.com', 'unregistered', 'reject', 'rejected');
      INSERT INTO failed_inbox_items(id, receive_log_id, alias_id, received_at, rcpt_to,
        alias_status, route_type, failed_destinations, r2_key)
        VALUES ('f', 'l', 'a', '2026-01-01', 'shop@example.com', 'registered', 'alias', '[]', 'f.eml');
    `);
    const tables = ["alias_destinations", "receive_logs", "failed_inbox_items"];
    const before = tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all());
    apply(
      db,
      migrations.filter((name) => name >= "0005"),
    );
    assert.deepEqual(
      tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all()),
      before,
    );
    assert.equal(
      db.prepare("SELECT local_part FROM aliases WHERE id = 'a'").get().local_part,
      "shop",
    );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.deepEqual(
      db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'migration_0005_%'").all(),
      [],
    );
  } finally {
    db.close();
  }
});

test("all migrations apply to an empty database", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON");
    apply(db, migrations);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM aliases").get().count, 0);
  } finally {
    db.close();
  }
});

test("removing subject search preserves original mail data", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("PRAGMA foreign_keys = ON");
    apply(
      db,
      migrations.filter((name) => name < "0011"),
    );
    db.exec(`
      INSERT INTO receive_logs(id, rcpt_to, alias_status, route_type, result, subject, subject_search)
        VALUES ('l', 'shop@example.com', 'unregistered', 'catch_all', 'failed', 'Original subject', 'derived text');
      INSERT INTO failed_inbox_items(id, receive_log_id, received_at, rcpt_to, alias_status,
        route_type, subject, subject_search, failed_destinations, r2_key)
        VALUES ('f', 'l', '2026-01-01', 'shop@example.com', 'unregistered', 'catch_all',
          'Original subject', 'derived text', '[]', 'f.eml');
    `);
    const tables = ["receive_logs", "failed_inbox_items"];
    const before = tables.map((table) =>
      db
        .prepare(`SELECT * FROM ${table}`)
        .all()
        .map((row) => {
          delete row.subject_search;
          return row;
        }),
    );
    apply(
      db,
      migrations.filter((name) => name >= "0011"),
    );
    assert.deepEqual(
      tables.map((table) => db.prepare(`SELECT * FROM ${table}`).all()),
      before,
    );
    for (const table of tables)
      assert.equal(
        db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .some((column) => column.name === "subject_search"),
        false,
      );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});
