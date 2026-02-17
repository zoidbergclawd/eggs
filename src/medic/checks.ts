import { getDb } from "../db.js";
import type { MedicFinding } from "../types.js";

/**
 * Find steps stuck in 'running' state for more than 30 minutes.
 */
export function checkStuckSteps(dbPath?: string): MedicFinding[] {
  const db = getDb(dbPath);
  const thirtyMinAgo = new Date(Date.now() - 30 * 60 * 1000).toISOString();

  const stuck = db
    .prepare(
      "SELECT id, run_id FROM steps WHERE status = 'running' AND updated_at < ?"
    )
    .all(thirtyMinAgo) as Array<{ id: string; run_id: string }>;

  return stuck.map((s) => ({
    severity: "warning" as const,
    message: `Step ${s.id} stuck running since before ${thirtyMinAgo}`,
    action: "reset_step" as const,
    runId: s.run_id,
    stepId: s.id,
  }));
}

/**
 * Find runs that are 'running' but have no non-terminal steps.
 */
export function checkZombieRuns(dbPath?: string): MedicFinding[] {
  const db = getDb(dbPath);
  const runs = db
    .prepare("SELECT id FROM runs WHERE status = 'running'")
    .all() as Array<{ id: string }>;

  const findings: MedicFinding[] = [];
  for (const run of runs) {
    const nonTerminal = db
      .prepare(
        "SELECT COUNT(*) as cnt FROM steps WHERE run_id = ? AND status NOT IN ('done', 'failed')"
      )
      .get(run.id) as { cnt: number };

    if (nonTerminal.cnt === 0) {
      findings.push({
        severity: "critical",
        message: `Zombie run ${run.id}: all steps terminal but run still running`,
        action: "fail_run",
        runId: run.id,
      });
    }
  }
  return findings;
}

/**
 * Find steps with high abandoned counts (>= 3).
 */
export function checkAbandonedSteps(dbPath?: string): MedicFinding[] {
  const db = getDb(dbPath);
  const abandoned = db
    .prepare(
      "SELECT id, run_id, abandoned_count FROM steps WHERE abandoned_count >= 3"
    )
    .all() as Array<{
    id: string;
    run_id: string;
    abandoned_count: number;
  }>;

  return abandoned.map((s) => ({
    severity: "warning" as const,
    message: `Step ${s.id} abandoned ${s.abandoned_count} times`,
    action: "none" as const,
    runId: s.run_id,
    stepId: s.id,
  }));
}
