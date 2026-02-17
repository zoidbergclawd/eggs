import { describe, it, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { getDb, closeDb } from "../db.js";
import { peekStep, claimStep, completeStep, failStep } from "./step-ops.js";

const TEST_DB = path.join(os.tmpdir(), `eggs-test-stepops-${Date.now()}.db`);

// ── Helpers ───────────────────────────────────────────────────────────

function insertRun(
  id: string,
  context: Record<string, string> = {},
): void {
  const now = new Date().toISOString();
  getDb(TEST_DB)
    .prepare(
      "INSERT INTO runs (id,workflow_id,task,status,context,created_at,updated_at) VALUES (?,?,?,?,?,?,?)",
    )
    .run(id, "wf", "task", "running", JSON.stringify(context), now, now);
}

function insertStep(opts: {
  id: string;
  runId: string;
  stepId: string;
  agentId: string;
  status?: string;
  type?: string;
  inputTemplate?: string;
  dependsOn?: string | null;
  loopConfig?: string | null;
  maxRetries?: number;
}): void {
  const now = new Date().toISOString();
  getDb(TEST_DB)
    .prepare(
      "INSERT INTO steps (id,run_id,step_id,agent_id,depends_on,input_template,expects,status,type,loop_config,max_retries,abandoned_count,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,0,?,?)",
    )
    .run(
      opts.id,
      opts.runId,
      opts.stepId,
      opts.agentId,
      opts.dependsOn ?? null,
      opts.inputTemplate ?? "Do {{task}}",
      "output",
      opts.status ?? "pending",
      opts.type ?? "single",
      opts.loopConfig ?? null,
      opts.maxRetries ?? 2,
      now,
      now,
    );
}

function insertStory(opts: {
  id: string;
  runId: string;
  storyIndex: number;
  storyId: string;
  title: string;
  status?: string;
}): void {
  const now = new Date().toISOString();
  getDb(TEST_DB)
    .prepare(
      'INSERT INTO stories (id,run_id,story_index,story_id,title,description,acceptance_criteria,status,retry_count,max_retries,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,0,2,?,?)',
    )
    .run(
      opts.id,
      opts.runId,
      opts.storyIndex,
      opts.storyId,
      opts.title,
      "desc",
      '["criteria"]',
      opts.status ?? "pending",
      now,
      now,
    );
}

function getStep(id: string): Record<string, unknown> {
  return getDb(TEST_DB)
    .prepare("SELECT * FROM steps WHERE id = ?")
    .get(id) as Record<string, unknown>;
}

function getStory(id: string): Record<string, unknown> {
  return getDb(TEST_DB)
    .prepare("SELECT * FROM stories WHERE id = ?")
    .get(id) as Record<string, unknown>;
}

function getRunContext(runId: string): Record<string, string> {
  const row = getDb(TEST_DB)
    .prepare("SELECT context FROM runs WHERE id = ?")
    .get(runId) as { context: string };
  return JSON.parse(row.context);
}

function countStories(runId: string): number {
  const row = getDb(TEST_DB)
    .prepare("SELECT COUNT(*) as cnt FROM stories WHERE run_id = ?")
    .get(runId) as { cnt: number };
  return Number(row.cnt);
}

// ── Setup / Teardown ──────────────────────────────────────────────────

beforeEach(() => {
  closeDb();
  try { fs.unlinkSync(TEST_DB); } catch { /* noop */ }
  try { fs.unlinkSync(TEST_DB + "-wal"); } catch { /* noop */ }
  try { fs.unlinkSync(TEST_DB + "-shm"); } catch { /* noop */ }
  // Open a fresh database; migrate runs automatically via getDb
  getDb(TEST_DB);
});

after(() => {
  closeDb();
  try { fs.unlinkSync(TEST_DB); } catch { /* noop */ }
  try { fs.unlinkSync(TEST_DB + "-wal"); } catch { /* noop */ }
  try { fs.unlinkSync(TEST_DB + "-shm"); } catch { /* noop */ }
});

// ── peekStep ──────────────────────────────────────────────────────────

describe("peekStep", () => {
  it("returns NO_WORK when no pending steps exist", () => {
    insertRun("run-1");
    const result = peekStep("agent-a");
    assert.equal(result.status, "NO_WORK");
    assert.equal(result.count, 0);
  });

  it("returns HAS_WORK with correct count", () => {
    insertRun("run-1");
    insertStep({ id: "s1", runId: "run-1", stepId: "step-1", agentId: "agent-a" });
    insertStep({ id: "s2", runId: "run-1", stepId: "step-2", agentId: "agent-a" });
    insertStep({ id: "s3", runId: "run-1", stepId: "step-3", agentId: "agent-a" });

    const result = peekStep("agent-a");
    assert.equal(result.status, "HAS_WORK");
    assert.equal(result.count, 3);
  });

  it("only counts pending steps (not running/done/failed/waiting)", () => {
    insertRun("run-1");
    insertStep({ id: "s1", runId: "run-1", stepId: "step-1", agentId: "agent-a", status: "pending" });
    insertStep({ id: "s2", runId: "run-1", stepId: "step-2", agentId: "agent-a", status: "running" });
    insertStep({ id: "s3", runId: "run-1", stepId: "step-3", agentId: "agent-a", status: "done" });
    insertStep({ id: "s4", runId: "run-1", stepId: "step-4", agentId: "agent-a", status: "failed" });
    insertStep({ id: "s5", runId: "run-1", stepId: "step-5", agentId: "agent-a", status: "waiting" });

    const result = peekStep("agent-a");
    assert.equal(result.status, "HAS_WORK");
    assert.equal(result.count, 1);
  });

  it("only counts steps for the specified agent", () => {
    insertRun("run-1");
    insertStep({ id: "s1", runId: "run-1", stepId: "step-1", agentId: "agent-a" });
    insertStep({ id: "s2", runId: "run-1", stepId: "step-2", agentId: "agent-b" });
    insertStep({ id: "s3", runId: "run-1", stepId: "step-3", agentId: "agent-b" });

    const resultA = peekStep("agent-a");
    assert.equal(resultA.status, "HAS_WORK");
    assert.equal(resultA.count, 1);

    const resultB = peekStep("agent-b");
    assert.equal(resultB.status, "HAS_WORK");
    assert.equal(resultB.count, 2);

    const resultC = peekStep("agent-c");
    assert.equal(resultC.status, "NO_WORK");
    assert.equal(resultC.count, 0);
  });
});

// ── claimStep ─────────────────────────────────────────────────────────

describe("claimStep", () => {
  it("returns null when no pending steps exist", () => {
    insertRun("run-1");
    const result = claimStep("agent-a");
    assert.equal(result, null);
  });

  it("claims the step and sets its status to running", () => {
    insertRun("run-1");
    insertStep({ id: "s1", runId: "run-1", stepId: "step-1", agentId: "agent-a" });

    const result = claimStep("agent-a");
    assert.notEqual(result, null);

    const step = getStep("s1");
    assert.equal(step.status, "running");
  });

  it("resolves template with run context", () => {
    insertRun("run-1", { task: "build" });
    insertStep({
      id: "s1",
      runId: "run-1",
      stepId: "step-1",
      agentId: "agent-a",
      inputTemplate: "Do {{task}}",
    });

    const result = claimStep("agent-a");
    assert.notEqual(result, null);
    assert.equal(result!.resolvedInput, "Do build");
  });

  it("returns correct fields", () => {
    insertRun("run-1", { project: "eggs" });
    insertStep({
      id: "s1",
      runId: "run-1",
      stepId: "plan",
      agentId: "planner",
      type: "single",
      inputTemplate: "Plan {{project}}",
    });

    const result = claimStep("planner");
    assert.notEqual(result, null);
    assert.equal(result!.stepRowId, "s1");
    assert.equal(result!.stepId, "plan");
    assert.equal(result!.runId, "run-1");
    assert.equal(result!.resolvedInput, "Plan eggs");
    assert.equal(result!.type, "single");
    assert.equal(result!.storyContext, undefined);
  });

  it("returns storyContext and marks story running for loop steps with pending stories", () => {
    insertRun("run-1");
    insertStep({
      id: "s1",
      runId: "run-1",
      stepId: "impl",
      agentId: "coder",
      type: "loop",
    });
    insertStory({
      id: "st-1",
      runId: "run-1",
      storyIndex: 0,
      storyId: "story-login",
      title: "Login feature",
    });
    insertStory({
      id: "st-2",
      runId: "run-1",
      storyIndex: 1,
      storyId: "story-logout",
      title: "Logout feature",
    });

    const result = claimStep("coder");
    assert.notEqual(result, null);
    assert.equal(result!.type, "loop");

    // Should get story context for the first pending story (by story_index)
    assert.notEqual(result!.storyContext, undefined);
    assert.equal(result!.storyContext!.storyId, "st-1");
    assert.equal(result!.storyContext!.title, "Login feature");
    assert.equal(result!.storyContext!.description, "desc");
    assert.deepEqual(result!.storyContext!.acceptanceCriteria, ["criteria"]);

    // Story should be marked as running
    const story = getStory("st-1");
    assert.equal(story.status, "running");

    // Second story should still be pending
    const story2 = getStory("st-2");
    assert.equal(story2.status, "pending");
  });

  it("only claims steps for the specified agent", () => {
    insertRun("run-1");
    insertStep({ id: "s1", runId: "run-1", stepId: "step-1", agentId: "agent-b" });

    const result = claimStep("agent-a");
    assert.equal(result, null);

    // Step should remain pending
    const step = getStep("s1");
    assert.equal(step.status, "pending");
  });
});

// ── completeStep ──────────────────────────────────────────────────────

describe("completeStep", () => {
  it("marks step as done and stores output", () => {
    insertRun("run-1");
    insertStep({
      id: "s1",
      runId: "run-1",
      stepId: "step-1",
      agentId: "agent-a",
      status: "running",
    });

    completeStep("s1", "RESULT: success");

    const step = getStep("s1");
    assert.equal(step.status, "done");
    assert.equal(step.output, "RESULT: success");
  });

  it("parses KEY:VALUE output and merges into run context", () => {
    insertRun("run-1", { existing: "value" });
    insertStep({
      id: "s1",
      runId: "run-1",
      stepId: "step-1",
      agentId: "agent-a",
      status: "running",
    });

    completeStep("s1", "PLAN: do things\nSTATUS: green");

    const context = getRunContext("run-1");
    assert.equal(context.existing, "value");
    assert.equal(context.PLAN, "do things");
    assert.equal(context.STATUS, "green");
  });

  it("throws for nonexistent step", () => {
    assert.throws(
      () => completeStep("nonexistent-id", "output"),
      { message: "Step not found: nonexistent-id" },
    );
  });

  it("inserts stories when STORIES_JSON is present in output", () => {
    insertRun("run-1");
    insertStep({
      id: "s1",
      runId: "run-1",
      stepId: "plan",
      agentId: "planner",
      status: "running",
    });

    const stories = JSON.stringify([
      {
        storyId: "auth-login",
        title: "Login Flow",
        description: "Implement login",
        acceptanceCriteria: ["User can log in", "Token is stored"],
      },
      {
        storyId: "auth-signup",
        title: "Signup Flow",
        description: "Implement signup",
        acceptanceCriteria: ["User can register"],
      },
    ]);

    completeStep("s1", `STORIES_JSON: ${stories}`);

    assert.equal(countStories("run-1"), 2);

    // Verify stories were inserted with correct data
    const rows = getDb(TEST_DB)
      .prepare("SELECT * FROM stories WHERE run_id = ? ORDER BY story_index")
      .all("run-1") as Array<Record<string, unknown>>;

    assert.equal(rows.length, 2);
    assert.equal(rows[0].story_id, "auth-login");
    assert.equal(rows[0].title, "Login Flow");
    assert.equal(rows[0].status, "pending");
    assert.equal(rows[0].story_index, 0);

    assert.equal(rows[1].story_id, "auth-signup");
    assert.equal(rows[1].title, "Signup Flow");
    assert.equal(rows[1].story_index, 1);
  });

  it("advances pipeline: dependent step becomes pending when dependency is done", () => {
    insertRun("run-1");
    insertStep({
      id: "s1",
      runId: "run-1",
      stepId: "plan",
      agentId: "planner",
      status: "running",
    });
    insertStep({
      id: "s2",
      runId: "run-1",
      stepId: "implement",
      agentId: "coder",
      status: "waiting",
      dependsOn: '["plan"]',
    });

    // Before completion, dependent step should be waiting
    assert.equal(getStep("s2").status, "waiting");

    completeStep("s1", "PLAN: the plan");

    // After completion, dependent step should be promoted to pending
    assert.equal(getStep("s2").status, "pending");
  });
});

// ── failStep ──────────────────────────────────────────────────────────

describe("failStep", () => {
  it("resets step to pending when retries remain", () => {
    insertRun("run-1");
    insertStep({
      id: "s1",
      runId: "run-1",
      stepId: "step-1",
      agentId: "agent-a",
      status: "running",
      maxRetries: 3,
    });

    failStep("s1", "something broke");

    const step = getStep("s1");
    assert.equal(step.status, "pending");
    assert.equal(step.retry_count, 1);
  });

  it("marks step as failed when retries are exhausted", () => {
    insertRun("run-1");
    insertStep({
      id: "s1",
      runId: "run-1",
      stepId: "step-1",
      agentId: "agent-a",
      status: "running",
      maxRetries: 1,
    });

    // retry_count starts at 0, max_retries = 1
    // After first fail: retry_count becomes 1, which is NOT < 1, so it should be failed
    failStep("s1", "fatal error");

    const step = getStep("s1");
    assert.equal(step.status, "failed");
    assert.equal(step.retry_count, 1);
    assert.equal(step.output, "fatal error");
  });

  it("increments retry_count on each failure", () => {
    insertRun("run-1");
    insertStep({
      id: "s1",
      runId: "run-1",
      stepId: "step-1",
      agentId: "agent-a",
      status: "running",
      maxRetries: 5,
    });

    failStep("s1", "error 1");
    assert.equal(getStep("s1").retry_count, 1);
    assert.equal(getStep("s1").status, "pending");

    // Simulate re-claiming and failing again
    getDb(TEST_DB)
      .prepare("UPDATE steps SET status = 'running' WHERE id = ?")
      .run("s1");

    failStep("s1", "error 2");
    assert.equal(getStep("s1").retry_count, 2);
    assert.equal(getStep("s1").status, "pending");

    // Fail two more times to reach max_retries (5)
    getDb(TEST_DB)
      .prepare("UPDATE steps SET status = 'running' WHERE id = ?")
      .run("s1");
    failStep("s1", "error 3");
    assert.equal(getStep("s1").retry_count, 3);
    assert.equal(getStep("s1").status, "pending");

    getDb(TEST_DB)
      .prepare("UPDATE steps SET status = 'running' WHERE id = ?")
      .run("s1");
    failStep("s1", "error 4");
    assert.equal(getStep("s1").retry_count, 4);
    assert.equal(getStep("s1").status, "pending");

    getDb(TEST_DB)
      .prepare("UPDATE steps SET status = 'running' WHERE id = ?")
      .run("s1");
    failStep("s1", "error 5");
    assert.equal(getStep("s1").retry_count, 5);
    assert.equal(getStep("s1").status, "failed");
  });

  it("throws for nonexistent step", () => {
    assert.throws(
      () => failStep("nonexistent-id", "error"),
      { message: "Step not found: nonexistent-id" },
    );
  });

  it("handles undefined error gracefully (Bug 7: SQLite bind error)", () => {
    insertRun("run-1");
    insertStep({
      id: "s1",
      runId: "run-1",
      stepId: "step-1",
      agentId: "agent-a",
      status: "running",
      maxRetries: 1,
    });

    // Callers might pass undefined when catching non-Error exceptions
    // This must not throw a SQLite bind error
    failStep("s1", undefined as unknown as string);

    const step = getStep("s1");
    assert.equal(step.status, "failed");
    // Should store a fallback string, not crash
    assert.equal(typeof step.output, "string");
  });
});

// ── completeStep: defensive guards ──────────────────────────────────

describe("completeStep defensive guards", () => {
  it("handles undefined output gracefully", () => {
    insertRun("run-1");
    insertStep({
      id: "s1",
      runId: "run-1",
      stepId: "step-1",
      agentId: "agent-a",
      status: "running",
    });

    // Callers might pass undefined output
    completeStep("s1", undefined as unknown as string);

    const step = getStep("s1");
    assert.equal(step.status, "done");
    assert.equal(typeof step.output, "string");
  });
});
