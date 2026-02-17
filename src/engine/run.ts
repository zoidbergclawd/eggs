import crypto from "node:crypto";
import { getDb } from "../db.js";
import { loadWorkflow } from "../workflow/loader.js";
import type { WorkflowSpec } from "../types.js";

/**
 * Create a new run from a workflow YAML file.
 * Inserts run + step rows, returns the run id.
 */
export function createRun(
  workflowPath: string,
  task: string,
  repoPath?: string,
  branch?: string
): string {
  const runId = crypto.randomUUID();
  const workflow = loadWorkflow(workflowPath);
  const now = new Date().toISOString();
  const db = getDb();

  // Build a set of step ids that are referenced as verify targets
  const verifyTargets = new Set<string>();
  for (const step of workflow.steps) {
    if (step.verifyEach) {
      verifyTargets.add(step.verifyEach);
    }
    if (step.loop?.verifyStep) {
      verifyTargets.add(step.loop.verifyStep);
    }
  }

  // Insert run row
  db.prepare(
    `INSERT INTO runs (id, workflow_id, task, status, context, repo_path, branch, created_at, updated_at)
     VALUES (?, ?, ?, 'running', ?, ?, ?, ?, ?)`
  ).run(
    runId,
    workflow.id,
    task,
    JSON.stringify(workflow.context ?? {}),
    repoPath ?? null,
    branch ?? null,
    now,
    now
  );

  // Insert step rows
  const insertStep = db.prepare(
    `INSERT INTO steps (id, run_id, step_id, agent_id, depends_on, input_template, expects, status, type, loop_config, max_retries, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  for (const step of workflow.steps) {
    const stepRowId = crypto.randomUUID();
    let status: string;

    if (verifyTargets.has(step.id)) {
      // This step is triggered by a loop's verifyEach -- starts waiting
      status = "waiting";
    } else if (step.dependsOn && step.dependsOn.length > 0) {
      // Has dependencies -- starts waiting
      status = "waiting";
    } else {
      // No deps and not a verify target -- starts pending
      status = "pending";
    }

    const dependsOnStr =
      step.dependsOn && step.dependsOn.length > 0
        ? JSON.stringify(step.dependsOn)
        : null;

    const loopConfig = step.loop ? JSON.stringify(step.loop) : null;
    const maxRetries = step.maxRetries ?? 2;
    const type = step.type ?? "single";

    insertStep.run(
      stepRowId,
      runId,
      step.id,
      step.agent,
      dependsOnStr,
      step.input,
      step.expects,
      status,
      type,
      loopConfig,
      maxRetries,
      now,
      now
    );
  }

  return runId;
}

/**
 * Get a run by id.
 */
export function getRun(
  runId: string
):
  | {
      id: string;
      workflow_id: string;
      task: string;
      status: string;
      context: string;
      repo_path: string | null;
      branch: string | null;
      created_at: string;
      updated_at: string;
    }
  | undefined {
  const db = getDb();
  const row = db.prepare("SELECT * FROM runs WHERE id = ?").get(runId) as
    | {
        id: string;
        workflow_id: string;
        task: string;
        status: string;
        context: string;
        repo_path: string | null;
        branch: string | null;
        created_at: string;
        updated_at: string;
      }
    | undefined;
  return row;
}

/**
 * Get all steps for a run.
 */
export function getRunSteps(
  runId: string
): Array<{
  id: string;
  run_id: string;
  step_id: string;
  agent_id: string;
  depends_on: string | null;
  input_template: string;
  expects: string;
  status: string;
  type: string;
  loop_config: string | null;
  output: string | null;
  retry_count: number;
  max_retries: number;
  abandoned_count: number;
  current_story_id: string | null;
  created_at: string;
  updated_at: string;
}> {
  const db = getDb();
  return db.prepare("SELECT * FROM steps WHERE run_id = ?").all(runId) as Array<{
    id: string;
    run_id: string;
    step_id: string;
    agent_id: string;
    depends_on: string | null;
    input_template: string;
    expects: string;
    status: string;
    type: string;
    loop_config: string | null;
    output: string | null;
    retry_count: number;
    max_retries: number;
    abandoned_count: number;
    current_story_id: string | null;
    created_at: string;
    updated_at: string;
  }>;
}

/**
 * Cancel a run. Sets run to 'cancelled' and all non-terminal steps to 'failed'.
 */
export function cancelRun(runId: string): void {
  const db = getDb();
  const now = new Date().toISOString();

  db.prepare(
    "UPDATE runs SET status = 'cancelled', updated_at = ? WHERE id = ?"
  ).run(now, runId);

  db.prepare(
    `UPDATE steps SET status = 'failed', updated_at = ?
     WHERE run_id = ? AND status NOT IN ('done', 'failed')`
  ).run(now, runId);
}
