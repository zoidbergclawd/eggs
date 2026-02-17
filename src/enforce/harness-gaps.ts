import crypto from "node:crypto";
import { getDb } from "../db.js";

export interface HarnessGap {
  id: string;
  issueRef: string | null;
  description: string;
  createdAt: string;
  resolvedAt: string | null;
  slaDays: number | null;
}

export function addGap(
  description: string,
  issueRef?: string,
  slaDays?: number,
  dbPath?: string
): string {
  const db = getDb(dbPath);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    "INSERT INTO harness_gaps (id, issue_ref, description, created_at, resolved_at, sla_days) VALUES (?, ?, ?, ?, NULL, ?)"
  ).run(id, issueRef ?? null, description, now, slaDays ?? null);
  return id;
}

export function listGaps(dbPath?: string): HarnessGap[] {
  const db = getDb(dbPath);
  return mapGapRows(
    db.prepare("SELECT * FROM harness_gaps ORDER BY created_at DESC").all()
  );
}

export function listOpenGaps(dbPath?: string): HarnessGap[] {
  const db = getDb(dbPath);
  return mapGapRows(
    db
      .prepare(
        "SELECT * FROM harness_gaps WHERE resolved_at IS NULL ORDER BY created_at DESC"
      )
      .all()
  );
}

export function closeGap(id: string, dbPath?: string): void {
  const db = getDb(dbPath);
  const now = new Date().toISOString();
  db.prepare("UPDATE harness_gaps SET resolved_at = ? WHERE id = ?").run(
    now,
    id
  );
}

export function getGap(id: string, dbPath?: string): HarnessGap | undefined {
  const db = getDb(dbPath);
  const row = db.prepare("SELECT * FROM harness_gaps WHERE id = ?").get(id) as
    | GapRow
    | undefined;
  if (!row) return undefined;
  return mapGapRow(row);
}

type GapRow = {
  id: string;
  issue_ref: string | null;
  description: string;
  created_at: string;
  resolved_at: string | null;
  sla_days: number | null;
};

function mapGapRow(r: GapRow): HarnessGap {
  return {
    id: r.id,
    issueRef: r.issue_ref,
    description: r.description,
    createdAt: r.created_at,
    resolvedAt: r.resolved_at,
    slaDays: r.sla_days,
  };
}

function mapGapRows(rows: unknown[]): HarnessGap[] {
  return (rows as GapRow[]).map(mapGapRow);
}
