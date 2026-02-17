import { getDb } from "../db.js";

/**
 * Advance the pipeline for a run.
 *
 * 1. Guard: skip if run is already terminal (failed/cancelled/completed).
 * 2. Find 'waiting' steps whose depends_on are ALL 'done'.
 * 3. Promote those to 'pending'.
 * 4. If no waiting steps remain and all steps are terminal (done/failed),
 *    mark the run as 'completed' (all done) or 'failed' (any failed).
 */
export function advancePipeline(runId: string): void {
  const db = getDb();
  const now = new Date().toISOString();

  // Guard: don't advance if run is already terminal
  const run = db.prepare("SELECT status FROM runs WHERE id = ?").get(runId) as
    | { status: string }
    | undefined;

  if (!run) return;
  if (run.status === "failed" || run.status === "cancelled" || run.status === "completed") {
    return;
  }

  // Get all steps for this run
  const steps = db.prepare("SELECT * FROM steps WHERE run_id = ?").all(runId) as Array<{
    id: string;
    step_id: string;
    depends_on: string | null;
    status: string;
    loop_config: string | null;
  }>;

  // Build a map of step_id -> status for dependency lookups
  const stepStatusMap = new Map<string, string>();
  for (const step of steps) {
    stepStatusMap.set(step.step_id, step.status);
  }

  // Build set of verify target step IDs — these are activated by
  // the loop (completeLoopStory), not by pipeline dependency resolution.
  const verifyTargets = new Set<string>();
  for (const step of steps) {
    if (step.loop_config) {
      try {
        const config = JSON.parse(step.loop_config);
        if (config.verifyStep) verifyTargets.add(config.verifyStep);
      } catch { /* ignore malformed */ }
    }
  }

  // Find waiting steps whose deps are all done, promote to pending
  for (const step of steps) {
    if (step.status !== "waiting") continue;

    // Skip verify targets — they are activated by the loop, not by deps
    if (verifyTargets.has(step.step_id)) continue;

    if (!step.depends_on) {
      // No deps but waiting -- promote (shouldn't normally happen, but be safe)
      db.prepare("UPDATE steps SET status = 'pending', updated_at = ? WHERE id = ?").run(
        now,
        step.id
      );
      step.status = "pending"; // update local copy
      continue;
    }

    const deps: string[] = JSON.parse(step.depends_on);
    const allDone = deps.every((dep) => stepStatusMap.get(dep) === "done");

    if (allDone) {
      db.prepare("UPDATE steps SET status = 'pending', updated_at = ? WHERE id = ?").run(
        now,
        step.id
      );
      step.status = "pending"; // update local copy
    }
  }

  // Check if run is complete
  const hasWaiting = steps.some((s) => s.status === "waiting");
  const hasPending = steps.some((s) => s.status === "pending");
  const hasRunning = steps.some((s) => s.status === "running");

  if (!hasWaiting && !hasPending && !hasRunning) {
    // All steps are terminal -- determine final run status
    const hasFailed = steps.some((s) => s.status === "failed");
    const newStatus = hasFailed ? "failed" : "completed";
    db.prepare("UPDATE runs SET status = ?, updated_at = ? WHERE id = ?").run(
      newStatus,
      now,
      runId
    );
  }
}
