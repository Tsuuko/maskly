import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ALIAS_STATUSES,
  ALIAS_STATUSES_FOR_LOG,
  DESTINATION_STATUSES,
  GENERATION_MODES,
  LOG_RESULTS,
  ROUTE_TYPES,
} from "./index.js";

// The D1 schema's CHECK constraints and the shared type lists are maintained
// by hand on both sides; this test fails when either drifts.

const sql = readFileSync(new URL("../../../migrations/0001_initial.sql", import.meta.url), "utf8");

function checkValues(column: string, occurrence = 0): string[] {
  const matches = [
    ...sql.matchAll(new RegExp(`${column} TEXT[^\\n]*CHECK \\(${column} IN \\(([^)]+)\\)\\)`, "g")),
  ];
  const values = matches[occurrence]?.[1];
  if (!values) throw new Error(`No CHECK constraint #${occurrence} found for column: ${column}`);
  return values
    .split(",")
    .map((value) => value.trim().replace(/^'|'$/g, ""))
    .sort();
}

describe("D1 schema and shared type lists stay in sync", () => {
  it("destinations.status matches DESTINATION_STATUSES", () =>
    expect(checkValues("status")).toEqual([...DESTINATION_STATUSES].sort()));
  it("aliases.status matches ALIAS_STATUSES", () =>
    expect(checkValues("status", 1)).toEqual([...ALIAS_STATUSES].sort()));
  it("generation modes match GENERATION_MODES", () =>
    expect(checkValues("generation_mode")).toEqual([...GENERATION_MODES].sort()));
  it("receive_logs.result matches LOG_RESULTS", () =>
    expect(checkValues("result")).toEqual([...LOG_RESULTS].sort()));
  it("receive_logs.route_type matches ROUTE_TYPES", () =>
    expect(checkValues("route_type")).toEqual([...ROUTE_TYPES].sort()));
  it("receive_logs.alias_status matches ALIAS_STATUSES_FOR_LOG", () =>
    expect(checkValues("alias_status")).toEqual([...ALIAS_STATUSES_FOR_LOG].sort()));
});
