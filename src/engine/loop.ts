import { getDb } from "../db.js";
import { advancePipeline } from "./pipeline.js";

/**
 * Claim the next pending story for a loop step.
 */
export function claimLoopStory(stepRowId: string): {
  storyId: string;
  title: string;
  description: string;
  acceptanceCriteria: string[];
  feedback?: string;
} | null {
  const db = getDb();
  const now = new Date().toISOString();

  const step = db
    .prepare("SELECT run_id FROM steps WHERE id = ?")
    .get(stepRowId) as { run_id: string } | undefined;

  if (!step) return null;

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
        output: string | null;
      }
    | undefined;

  if (!story) return null;

  db.prepare(
    "UPDATE stories SET status = 'running', updated_at = ? WHERE id = ?"
  ).run(now, story.id);

  db.prepare(
    "UPDATE steps SET current_story_id = ?, updated_at = ? WHERE id = ?"
  ).run(story.id, now, stepRowId);

  return {
    storyId: story.id,
    title: story.title,
    description: story.description,
    acceptanceCriteria: JSON.parse(story.acceptance_criteria),
    feedback: story.output ?? undefined,
  };
}

/**
 * Complete a story in a loop step.
 * If the step has a verify step, sets it to pending.
 * Otherwise checks if the loop should continue.
 */
export function completeLoopStory(
  stepRowId: string,
  storyId: string,
  output: string
): void {
  const db = getDb();
  const now = new Date().toISOString();

  db.prepare(
    "UPDATE stories SET status = 'done', output = ?, updated_at = ? WHERE id = ?"
  ).run(output, now, storyId);

  // Check if this step has a verify step configured in loop_config
  const step = db
    .prepare("SELECT run_id, loop_config FROM steps WHERE id = ?")
    .get(stepRowId) as {
    run_id: string;
    loop_config: string | null;
  };

  let verifyStepId: string | undefined;
  if (step.loop_config) {
    const config = JSON.parse(step.loop_config);
    verifyStepId = config.verifyStep;
  }

  if (verifyStepId) {
    // Set the verify step to pending
    db.prepare(
      "UPDATE steps SET status = 'pending', updated_at = ? WHERE run_id = ? AND step_id = ?"
    ).run(now, step.run_id, verifyStepId);
  } else {
    checkLoopContinuation(stepRowId);
  }
}

/**
 * Handle the result of a verify step in a verify-each loop.
 */
export function handleVerifyResult(
  verifyStepRowId: string,
  loopStepRowId: string,
  status: "done" | "retry",
  feedback?: string
): void {
  const db = getDb();
  const now = new Date().toISOString();

  const loopStep = db
    .prepare("SELECT current_story_id, run_id FROM steps WHERE id = ?")
    .get(loopStepRowId) as {
    current_story_id: string | null;
    run_id: string;
  };

  if (!loopStep.current_story_id) return;

  // Reset verify step back to waiting for next story
  db.prepare(
    "UPDATE steps SET status = 'waiting', updated_at = ? WHERE id = ?"
  ).run(now, verifyStepRowId);

  if (status === "done") {
    // Story verified — continue loop
    checkLoopContinuation(loopStepRowId);
  } else {
    // Retry — reset story to pending with feedback
    const story = db
      .prepare("SELECT retry_count, max_retries FROM stories WHERE id = ?")
      .get(loopStep.current_story_id) as {
      retry_count: number;
      max_retries: number;
    };

    const newRetry = story.retry_count + 1;
    if (newRetry >= story.max_retries) {
      db.prepare(
        "UPDATE stories SET status = 'failed', retry_count = ?, output = ?, updated_at = ? WHERE id = ?"
      ).run(newRetry, feedback ?? "", now, loopStep.current_story_id);

      // Fail the run
      db.prepare(
        "UPDATE runs SET status = 'failed', updated_at = ? WHERE id = ?"
      ).run(now, loopStep.run_id);
    } else {
      db.prepare(
        "UPDATE stories SET status = 'pending', retry_count = ?, output = ?, updated_at = ? WHERE id = ?"
      ).run(newRetry, feedback ?? "", now, loopStep.current_story_id);

      // Set loop step back to pending so developer re-claims with feedback
      db.prepare(
        "UPDATE steps SET status = 'pending', updated_at = ? WHERE id = ?"
      ).run(now, loopStepRowId);
    }
  }
}

/**
 * Check if a loop step has more stories to process.
 * If yes, set step back to pending. If no, mark done and advance.
 */
export function checkLoopContinuation(stepRowId: string): void {
  const db = getDb();
  const now = new Date().toISOString();

  const step = db
    .prepare("SELECT run_id, loop_config FROM steps WHERE id = ?")
    .get(stepRowId) as { run_id: string; loop_config: string | null };

  const pending = db
    .prepare(
      "SELECT COUNT(*) as cnt FROM stories WHERE run_id = ? AND status = 'pending'"
    )
    .get(step.run_id) as { cnt: number };

  if (pending.cnt > 0) {
    db.prepare(
      "UPDATE steps SET status = 'pending', updated_at = ? WHERE id = ?"
    ).run(now, stepRowId);
  } else {
    db.prepare(
      "UPDATE steps SET status = 'done', updated_at = ? WHERE id = ?"
    ).run(now, stepRowId);

    // If loop has a verify target and there were no stories at all,
    // mark the verify step as done (nothing to verify).
    if (step.loop_config) {
      const config = JSON.parse(step.loop_config);
      if (config.verifyStep) {
        const totalStories = db
          .prepare(
            "SELECT COUNT(*) as cnt FROM stories WHERE run_id = ?"
          )
          .get(step.run_id) as { cnt: number };

        if (totalStories.cnt === 0) {
          db.prepare(
            "UPDATE steps SET status = 'done', updated_at = ? WHERE run_id = ? AND step_id = ?"
          ).run(now, step.run_id, config.verifyStep);
        }
      }
    }

    advancePipeline(step.run_id);
  }
}
