import crypto from "node:crypto";
import { getDb } from "../db.js";
import {
  resolveTemplate,
  parseOutputKeyValues,
  parseStoriesJson,
} from "../lib/template.js";
import { advancePipeline } from "./pipeline.js";

// ── Types ──────────────────────────────────────────────────────────

export interface PeekResult {
  status: "HAS_WORK" | "NO_WORK";
  count: number;
}

export interface ClaimResult {
  stepRowId: string;
  stepId: string;
  runId: string;
  resolvedInput: string;
  type: string;
  storyContext?: {
    storyId: string;
    title: string;
    description: string;
    acceptanceCriteria: string[];
    feedback?: string;
  };
}

// ── Peek ───────────────────────────────────────────────────────────

/**
 * Check whether an agent has pending work without claiming it.
 */
export function peekStep(agentId: string): PeekResult {
  const db = getDb();
  const row = db
    .prepare(
      "SELECT COUNT(*) as cnt FROM steps WHERE agent_id = ? AND status = 'pending'"
    )
    .get(agentId) as { cnt: number };

  const count = Number(row.cnt);
  return { status: count > 0 ? "HAS_WORK" : "NO_WORK", count };
}

// ── Claim ──────────────────────────────────────────────────────────

/**
 * Claim the next pending step for an agent.
 * Sets step status to 'running' and resolves the input template
 * against the run's context. For loop steps, also claims the next
 * pending story.
 */
export function claimStep(agentId: string): ClaimResult | null {
  const db = getDb();
  const now = new Date().toISOString();

  // 1. Find first pending step for this agent
  const step = db
    .prepare(
      `SELECT * FROM steps
       WHERE agent_id = ? AND status = 'pending'
       ORDER BY created_at
       LIMIT 1`
    )
    .get(agentId) as
    | {
        id: string;
        run_id: string;
        step_id: string;
        agent_id: string;
        input_template: string;
        type: string;
        loop_config: string | null;
        current_story_id: string | null;
      }
    | undefined;

  if (!step) return null;

  // 2. Get the run's context
  const run = db
    .prepare("SELECT context FROM runs WHERE id = ?")
    .get(step.run_id) as { context: string } | undefined;

  const context: Record<string, string> = run
    ? JSON.parse(run.context)
    : {};

  // 3. Resolve the input template
  const resolvedInput = resolveTemplate(step.input_template, context);

  // 4. Mark step as running
  db.prepare(
    "UPDATE steps SET status = 'running', updated_at = ? WHERE id = ?"
  ).run(now, step.id);

  // 5. For loop steps, claim the next pending story
  let storyContext: ClaimResult["storyContext"] | undefined;

  if (step.type === "loop") {
    const story = db
      .prepare(
        `SELECT * FROM stories
         WHERE run_id = ? AND status = 'pending'
         ORDER BY story_index
         LIMIT 1`
      )
      .get(step.run_id) as
      | {
          id: string;
          story_id: string;
          title: string;
          description: string;
          acceptance_criteria: string;
          status: string;
          output: string | null;
        }
      | undefined;

    if (story) {
      // Mark story as running
      db.prepare(
        "UPDATE stories SET status = 'running', updated_at = ? WHERE id = ?"
      ).run(now, story.id);

      // Link story to step
      db.prepare(
        "UPDATE steps SET current_story_id = ?, updated_at = ? WHERE id = ?"
      ).run(story.id, now, step.id);

      const criteria: string[] = JSON.parse(story.acceptance_criteria);

      storyContext = {
        storyId: story.id,
        title: story.title,
        description: story.description,
        acceptanceCriteria: criteria,
        feedback: story.output ?? undefined,
      };
    }
  }

  return {
    stepRowId: step.id,
    stepId: step.step_id,
    runId: step.run_id,
    resolvedInput,
    type: step.type,
    storyContext,
  };
}

// ── Complete ───────────────────────────────────────────────────────

/**
 * Mark a step as done. Parses KEY: VALUE pairs from the output,
 * merges them into the run context, inserts any STORIES_JSON stories,
 * and advances the pipeline.
 */
export function completeStep(stepRowId: string, output: string): void {
  const safeOutput = output ?? "";
  const db = getDb();
  const now = new Date().toISOString();

  // 1. Get the step row
  const step = db
    .prepare("SELECT * FROM steps WHERE id = ?")
    .get(stepRowId) as
    | { id: string; run_id: string; step_id: string }
    | undefined;

  if (!step) throw new Error(`Step not found: ${stepRowId}`);

  // 2. Parse KEY: VALUE pairs from output
  const parsed = parseOutputKeyValues(safeOutput);

  // 3. Merge parsed values into run context
  const run = db
    .prepare("SELECT context FROM runs WHERE id = ?")
    .get(step.run_id) as { context: string };

  const context: Record<string, string> = JSON.parse(run.context);
  for (const [key, value] of Object.entries(parsed)) {
    context[key] = value;
  }

  db.prepare("UPDATE runs SET context = ?, updated_at = ? WHERE id = ?").run(
    JSON.stringify(context),
    now,
    step.run_id
  );

  // 4. Check for STORIES_JSON and insert stories
  if ("STORIES_JSON" in parsed) {
    try {
      const stories = parseStoriesJson(safeOutput);
      const insertStory = db.prepare(
        `INSERT INTO stories (id, run_id, story_index, story_id, title, description, acceptance_criteria, status, retry_count, max_retries, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, 2, ?, ?)`
      );

      for (let i = 0; i < stories.length; i++) {
        const s = stories[i];
        insertStory.run(
          crypto.randomUUID(),
          step.run_id,
          i,
          s.storyId,
          s.title,
          s.description,
          JSON.stringify(s.acceptanceCriteria),
          now,
          now
        );
      }
    } catch {
      // If stories parsing fails, continue -- output is still saved
    }
  }

  // 5. Mark step as done
  db.prepare(
    "UPDATE steps SET status = 'done', output = ?, updated_at = ? WHERE id = ?"
  ).run(safeOutput, now, step.id);

  // 6. Advance pipeline
  advancePipeline(step.run_id);
}

// ── Fail ───────────────────────────────────────────────────────────

/**
 * Handle a step failure. If retries remain, resets to pending.
 * Otherwise marks the step as failed and advances the pipeline.
 */
export function failStep(stepRowId: string, error: string): void {
  const safeError = error ?? "(no error message)";
  const db = getDb();
  const now = new Date().toISOString();

  // 1. Get step row
  const step = db
    .prepare("SELECT * FROM steps WHERE id = ?")
    .get(stepRowId) as
    | {
        id: string;
        run_id: string;
        retry_count: number;
        max_retries: number;
      }
    | undefined;

  if (!step) throw new Error(`Step not found: ${stepRowId}`);

  // 2. Increment retry count
  const newRetryCount = step.retry_count + 1;

  if (newRetryCount < step.max_retries) {
    // 3. Retries remain: reset to pending
    db.prepare(
      "UPDATE steps SET status = 'pending', retry_count = ?, updated_at = ? WHERE id = ?"
    ).run(newRetryCount, now, step.id);
  } else {
    // 4. Retries exhausted: mark as failed
    db.prepare(
      "UPDATE steps SET status = 'failed', retry_count = ?, output = ?, updated_at = ? WHERE id = ?"
    ).run(newRetryCount, safeError, now, step.id);
  }

  // 5. Advance pipeline
  advancePipeline(step.run_id);
}
