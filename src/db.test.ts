import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { getDb, closeDb } from "./db.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const TEST_DB_PATH = path.join(os.tmpdir(), `eggs-test-${Date.now()}.db`);

describe("Database", () => {
  after(() => {
    closeDb();
    try {
      fs.unlinkSync(TEST_DB_PATH);
      fs.unlinkSync(TEST_DB_PATH + "-wal");
      fs.unlinkSync(TEST_DB_PATH + "-shm");
    } catch {
      /* ignore */
    }
  });

  it("creates database and runs migrations", () => {
    const db = getDb(TEST_DB_PATH);
    assert.ok(db, "database should be created");
  });

  it("creates all required tables", () => {
    const db = getDb(TEST_DB_PATH);
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
      )
      .all() as { name: string }[];
    const tableNames = tables.map((t) => t.name);

    assert.ok(tableNames.includes("runs"), "runs table should exist");
    assert.ok(tableNames.includes("steps"), "steps table should exist");
    assert.ok(tableNames.includes("stories"), "stories table should exist");
    assert.ok(
      tableNames.includes("medic_checks"),
      "medic_checks table should exist"
    );
    assert.ok(
      tableNames.includes("harness_gaps"),
      "harness_gaps table should exist"
    );
  });

  it("uses WAL journal mode", () => {
    const db = getDb(TEST_DB_PATH);
    const row = db.prepare("PRAGMA journal_mode").get() as {
      journal_mode: string;
    };
    assert.equal(row.journal_mode, "wal");
  });

  it("has foreign keys enabled", () => {
    const db = getDb(TEST_DB_PATH);
    const row = db.prepare("PRAGMA foreign_keys").get() as {
      foreign_keys: number;
    };
    assert.equal(row.foreign_keys, 1);
  });

  it("migration is idempotent", () => {
    // Close and reopen — migration runs again on open
    closeDb();
    const db = getDb(TEST_DB_PATH);
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
      )
      .all() as { name: string }[];
    assert.ok(tables.length >= 5, "should still have all tables");
  });

  it("runs table has correct columns", () => {
    const db = getDb(TEST_DB_PATH);
    const cols = db.prepare("PRAGMA table_info(runs)").all() as {
      name: string;
    }[];
    const colNames = cols.map((c) => c.name);
    for (const expected of [
      "id",
      "workflow_id",
      "task",
      "status",
      "context",
      "repo_path",
      "branch",
      "created_at",
      "updated_at",
    ]) {
      assert.ok(
        colNames.includes(expected),
        `runs should have column ${expected}`
      );
    }
  });

  it("steps table has correct columns", () => {
    const db = getDb(TEST_DB_PATH);
    const cols = db.prepare("PRAGMA table_info(steps)").all() as {
      name: string;
    }[];
    const colNames = cols.map((c) => c.name);
    for (const expected of [
      "id",
      "run_id",
      "step_id",
      "agent_id",
      "depends_on",
      "input_template",
      "expects",
      "status",
      "type",
      "loop_config",
      "output",
      "retry_count",
      "max_retries",
      "abandoned_count",
      "current_story_id",
      "created_at",
      "updated_at",
    ]) {
      assert.ok(
        colNames.includes(expected),
        `steps should have column ${expected}`
      );
    }
  });

  it("stories table has correct columns", () => {
    const db = getDb(TEST_DB_PATH);
    const cols = db.prepare("PRAGMA table_info(stories)").all() as {
      name: string;
    }[];
    const colNames = cols.map((c) => c.name);
    for (const expected of [
      "id",
      "run_id",
      "story_index",
      "story_id",
      "title",
      "description",
      "acceptance_criteria",
      "status",
      "output",
      "retry_count",
      "max_retries",
      "created_at",
      "updated_at",
    ]) {
      assert.ok(
        colNames.includes(expected),
        `stories should have column ${expected}`
      );
    }
  });
});
