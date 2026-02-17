import crypto from "node:crypto";
import { getDb } from "../db.js";
import {
  checkStuckSteps,
  checkZombieRuns,
  checkAbandonedSteps,
} from "./checks.js";
import type { MedicCheckResult, MedicFinding } from "../types.js";

/**
 * Run all medic health checks and auto-remediate where safe.
 */
export function runMedicCheck(dbPath?: string): MedicCheckResult {
  const findings: MedicFinding[] = [
    ...checkStuckSteps(dbPath),
    ...checkZombieRuns(dbPath),
    ...checkAbandonedSteps(dbPath),
  ];

  const db = getDb(dbPath);
  const now = new Date().toISOString();
  let actionsTaken = 0;

  for (const finding of findings) {
    if (finding.action === "reset_step" && finding.stepId) {
      db.prepare(
        "UPDATE steps SET status = 'pending', abandoned_count = abandoned_count + 1, updated_at = ? WHERE id = ?"
      ).run(now, finding.stepId);
      finding.remediated = true;
      actionsTaken++;
    } else if (finding.action === "fail_run" && finding.runId) {
      const failed = db
        .prepare(
          "SELECT COUNT(*) as cnt FROM steps WHERE run_id = ? AND status = 'failed'"
        )
        .get(finding.runId) as { cnt: number };
      const newStatus = failed.cnt > 0 ? "failed" : "completed";
      db.prepare(
        "UPDATE runs SET status = ?, updated_at = ? WHERE id = ?"
      ).run(newStatus, now, finding.runId);
      finding.remediated = true;
      actionsTaken++;
    }
  }

  const id = crypto.randomUUID();
  const result: MedicCheckResult = {
    id,
    checkedAt: now,
    issuesFound: findings.length,
    actionsTaken,
    summary:
      findings.length === 0
        ? "All clear"
        : `Found ${findings.length} issues, took ${actionsTaken} actions`,
    findings,
  };

  db.prepare(
    "INSERT INTO medic_checks (id, checked_at, issues_found, actions_taken, summary, details) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(
    id,
    now,
    findings.length,
    actionsTaken,
    result.summary,
    JSON.stringify(findings)
  );

  return result;
}

/**
 * Get recent medic check history.
 */
export function getMedicHistory(
  limit?: number,
  dbPath?: string
): MedicCheckResult[] {
  const db = getDb(dbPath);
  const rows = db
    .prepare("SELECT * FROM medic_checks ORDER BY checked_at DESC LIMIT ?")
    .all(limit ?? 20) as Array<{
    id: string;
    checked_at: string;
    issues_found: number;
    actions_taken: number;
    summary: string;
    details: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    checkedAt: r.checked_at,
    issuesFound: r.issues_found,
    actionsTaken: r.actions_taken,
    summary: r.summary ?? "",
    findings: r.details ? JSON.parse(r.details) : [],
  }));
}
