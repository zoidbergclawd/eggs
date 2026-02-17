import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const DB_DIR = path.join(os.homedir(), ".eggs");
const DB_PATH = path.join(DB_DIR, "eggs.db");

let _db: DatabaseSync | null = null;
let _dbOpenedAt = 0;
const DB_MAX_AGE_MS = 5000;

/**
 * Get a SQLite database connection. Reuses connection for 5 seconds,
 * then reopens to avoid stale WAL issues.
 */
export function getDb(dbPath?: string): DatabaseSync {
  const targetPath = dbPath ?? DB_PATH;
  const now = Date.now();

  if (_db && now - _dbOpenedAt < DB_MAX_AGE_MS) return _db;
  if (_db) {
    try {
      _db.close();
    } catch {
      /* ignore */
    }
  }

  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });

  _db = new DatabaseSync(targetPath);
  _dbOpenedAt = now;
  _db.exec("PRAGMA journal_mode=WAL");
  _db.exec("PRAGMA foreign_keys=ON");
  migrate(_db);
  return _db;
}

/**
 * Close the current database connection. Useful for tests.
 */
export function closeDb(): void {
  if (_db) {
    try {
      _db.close();
    } catch {
      /* ignore */
    }
    _db = null;
  }
}

/**
 * Get the default database path.
 */
export function getDbPath(): string {
  return DB_PATH;
}

function migrate(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL,
      task TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      context TEXT NOT NULL DEFAULT '{}',
      repo_path TEXT,
      branch TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS steps (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES runs(id),
      step_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      depends_on TEXT,
      input_template TEXT NOT NULL,
      expects TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'waiting',
      type TEXT NOT NULL DEFAULT 'single',
      loop_config TEXT,
      output TEXT,
      retry_count INTEGER DEFAULT 0,
      max_retries INTEGER DEFAULT 2,
      abandoned_count INTEGER DEFAULT 0,
      current_story_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stories (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES runs(id),
      story_index INTEGER NOT NULL,
      story_id TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      acceptance_criteria TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      output TEXT,
      retry_count INTEGER DEFAULT 0,
      max_retries INTEGER DEFAULT 2,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS medic_checks (
      id TEXT PRIMARY KEY,
      checked_at TEXT NOT NULL,
      issues_found INTEGER DEFAULT 0,
      actions_taken INTEGER DEFAULT 0,
      summary TEXT,
      details TEXT
    );

    CREATE TABLE IF NOT EXISTS harness_gaps (
      id TEXT PRIMARY KEY,
      issue_ref TEXT,
      description TEXT NOT NULL,
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      sla_days INTEGER
    );
  `);
}
