import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { bindNullable, json } from "./index.js";

describe("database primitives", () => {
  it("serializes JSON and nullable values", () => {
    expect(json(["dst_one"])).toBe('["dst_one"]');
    expect(bindNullable(undefined)).toBeNull();
    expect(bindNullable(0)).toBe(0);
  });

  it("keeps the six-table schema and relational delete rules", () => {
    const migrationPath = fileURLToPath(new URL("../migrations/0001_initial.sql", import.meta.url));
    const migration = readFileSync(migrationPath, "utf8");
    expect(migration.match(/CREATE TABLE IF NOT EXISTS/g)).toHaveLength(6);
    expect(migration).toContain("REFERENCES aliases(id) ON DELETE CASCADE");
    expect(migration).toContain("REFERENCES receive_logs(id) ON DELETE SET NULL");
  });
});
