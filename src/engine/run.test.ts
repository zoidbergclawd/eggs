import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createRun, getRun, getRunSteps, cancelRun } from "./run.js";
import { advancePipeline } from "./pipeline.js";
import { getDb, closeDb } from "../db.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

// ── Test fixtures ──────────────────────────────────────────────────

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "eggs-run-test-"));
const TEST_DB_PATH = path.join(TMP_DIR, "test.db");

const SIMPLE_WORKFLOW = `
id: test-workflow
agents:
  - id: agent-a
    workspace:
      base_dir: "."
      files: {}
steps:
  - id: step-1
    agent: agent-a
    input: "Do something"
    expects: "output"
`;

const MULTI_STEP_WORKFLOW = `
id: test-multi
agents:
  - id: agent-a
    workspace: { base_dir: ".", files: {} }
  - id: agent-b
    workspace: { base_dir: ".", files: {} }
steps:
  - id: step-1
    agent: agent-a
    input: "First"
    expects: "output"
  - id: step-2
    agent: agent-b
    depends_on: [step-1]
    input: "Second"
    expects: "output"
`;

const VERIFY_EACH_WORKFLOW = `
id: test-verify
agents:
  - id: dev
    workspace: { base_dir: ".", files: {} }
  - id: verifier
    workspace: { base_dir: ".", files: {} }
steps:
  - id: implement
    agent: dev
    type: loop
    verify_each: verify
    loop: { over: stories, completion: all_done, verify_step: verify }
    input: "Implement"
    expects: "output"
  - id: verify
    agent: verifier
    input: "Verify"
    expects: "output"
`;

const THREE_STEP_WORKFLOW = `
id: test-three
agents:
  - id: agent-a
    workspace: { base_dir: ".", files: {} }
  - id: agent-b
    workspace: { base_dir: ".", files: {} }
  - id: agent-c
    workspace: { base_dir: ".", files: {} }
steps:
  - id: step-1
    agent: agent-a
    input: "First"
    expects: "output"
  - id: step-2
    agent: agent-b
    depends_on: [step-1]
    input: "Second"
    expects: "output"
  - id: step-3
    agent: agent-c
    depends_on: [step-2]
    input: "Third"
    expects: "output"
`;

// YAML file paths
const simpleYaml = path.join(TMP_DIR, "simple.yaml");
const multiYaml = path.join(TMP_DIR, "multi.yaml");
const verifyYaml = path.join(TMP_DIR, "verify.yaml");
const threeStepYaml = path.join(TMP_DIR, "three-step.yaml");

// ── Helpers ────────────────────────────────────────────────────────

function resetDb(): void {
  closeDb();
  try {
    fs.unlinkSync(TEST_DB_PATH);
  } catch {
    /* ignore */
  }
  try {
    fs.unlinkSync(TEST_DB_PATH + "-wal");
  } catch {
    /* ignore */
  }
  try {
    fs.unlinkSync(TEST_DB_PATH + "-shm");
  } catch {
    /* ignore */
  }
  getDb(TEST_DB_PATH);
}

/**
 * Manually set a step's status in the database.
 * Useful for simulating step completion in pipeline tests.
 */
function setStepStatus(stepRowId: string, status: string): void {
  const db = getDb();
  db.prepare("UPDATE steps SET status = ?, updated_at = ? WHERE id = ?").run(
    status,
    new Date().toISOString(),
    stepRowId
  );
}

/**
 * Manually set a run's status in the database.
 */
function setRunStatus(runId: string, status: string): void {
  const db = getDb();
  db.prepare("UPDATE runs SET status = ?, updated_at = ? WHERE id = ?").run(
    status,
    new Date().toISOString(),
    runId
  );
}

// ── Tests ──────────────────────────────────────────────────────────

describe("Engine: run + pipeline", () => {
  before(() => {
    fs.writeFileSync(simpleYaml, SIMPLE_WORKFLOW);
    fs.writeFileSync(multiYaml, MULTI_STEP_WORKFLOW);
    fs.writeFileSync(verifyYaml, VERIFY_EACH_WORKFLOW);
    fs.writeFileSync(threeStepYaml, THREE_STEP_WORKFLOW);
  });

  after(() => {
    closeDb();
    try {
      fs.rmSync(TMP_DIR, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  beforeEach(() => {
    resetDb();
  });

  // ── createRun ──────────────────────────────────────────────────

  describe("createRun", () => {
    it("creates a run with status 'running' and correct workflow_id", () => {
      const runId = createRun(simpleYaml, "test task");
      const run = getRun(runId);
      assert.ok(run, "run should exist");
      assert.equal(run.status, "running");
      assert.equal(run.workflow_id, "test-workflow");
    });

    it("creates step rows matching workflow steps", () => {
      const runId = createRun(simpleYaml, "test task");
      const steps = getRunSteps(runId);
      assert.equal(steps.length, 1);
      assert.equal(steps[0].step_id, "step-1");
      assert.equal(steps[0].agent_id, "agent-a");
      assert.equal(steps[0].input_template, "Do something");
      assert.equal(steps[0].expects, "output");
    });

    it("sets no-dep steps to 'pending'", () => {
      const runId = createRun(simpleYaml, "test task");
      const steps = getRunSteps(runId);
      assert.equal(steps[0].status, "pending");
    });

    it("sets steps with depends_on to 'waiting'", () => {
      const runId = createRun(multiYaml, "test task");
      const steps = getRunSteps(runId);

      const step1 = steps.find((s) => s.step_id === "step-1")!;
      const step2 = steps.find((s) => s.step_id === "step-2")!;

      assert.equal(step1.status, "pending", "step-1 has no deps -> pending");
      assert.equal(step2.status, "waiting", "step-2 depends on step-1 -> waiting");
    });

    it("sets verify targets to 'waiting'", () => {
      const runId = createRun(verifyYaml, "test task");
      const steps = getRunSteps(runId);

      const implement = steps.find((s) => s.step_id === "implement")!;
      const verify = steps.find((s) => s.step_id === "verify")!;

      assert.equal(implement.status, "pending", "implement has no deps -> pending");
      assert.equal(verify.status, "waiting", "verify is a verify target -> waiting");
    });

    it("stores context, repo_path, and branch", () => {
      const runId = createRun(simpleYaml, "task", "/repo/path", "feature-branch");
      const run = getRun(runId);
      assert.ok(run);
      assert.equal(run.repo_path, "/repo/path");
      assert.equal(run.branch, "feature-branch");
      assert.equal(run.context, "{}");
    });

    it("defaults max_retries to 2", () => {
      const runId = createRun(simpleYaml, "test task");
      const steps = getRunSteps(runId);
      assert.equal(steps[0].max_retries, 2);
    });

    it("creates correct number of steps for multi-step workflow", () => {
      const runId = createRun(multiYaml, "test task");
      const steps = getRunSteps(runId);
      assert.equal(steps.length, 2);
    });

    it("stores depends_on as JSON for dependent steps", () => {
      const runId = createRun(multiYaml, "test task");
      const steps = getRunSteps(runId);
      const step2 = steps.find((s) => s.step_id === "step-2")!;
      assert.equal(step2.depends_on, JSON.stringify(["step-1"]));
    });

    it("stores null depends_on for steps without deps", () => {
      const runId = createRun(simpleYaml, "test task");
      const steps = getRunSteps(runId);
      assert.equal(steps[0].depends_on, null);
    });

    it("stores loop_config as JSON for loop steps", () => {
      const runId = createRun(verifyYaml, "test task");
      const steps = getRunSteps(runId);
      const implement = steps.find((s) => s.step_id === "implement")!;
      assert.equal(implement.type, "loop");
      const loopConfig = JSON.parse(implement.loop_config!);
      assert.equal(loopConfig.over, "stories");
      assert.equal(loopConfig.completion, "all_done");
    });

    it("sets null repo_path and branch when not provided", () => {
      const runId = createRun(simpleYaml, "test task");
      const run = getRun(runId);
      assert.ok(run);
      assert.equal(run.repo_path, null);
      assert.equal(run.branch, null);
    });
  });

  // ── getRun ─────────────────────────────────────────────────────

  describe("getRun", () => {
    it("returns the run by id", () => {
      const runId = createRun(simpleYaml, "find me");
      const run = getRun(runId);
      assert.ok(run);
      assert.equal(run.id, runId);
      assert.equal(run.task, "find me");
    });

    it("returns undefined for nonexistent run", () => {
      const run = getRun("nonexistent-id");
      assert.equal(run, undefined);
    });
  });

  // ── getRunSteps ────────────────────────────────────────────────

  describe("getRunSteps", () => {
    it("returns all steps for a run", () => {
      const runId = createRun(multiYaml, "test task");
      const steps = getRunSteps(runId);
      assert.equal(steps.length, 2);
      const stepIds = steps.map((s) => s.step_id).sort();
      assert.deepEqual(stepIds, ["step-1", "step-2"]);
    });

    it("returns empty array for nonexistent run", () => {
      const steps = getRunSteps("nonexistent-id");
      assert.equal(steps.length, 0);
    });
  });

  // ── cancelRun ──────────────────────────────────────────────────

  describe("cancelRun", () => {
    it("sets run status to 'cancelled'", () => {
      const runId = createRun(simpleYaml, "test task");
      cancelRun(runId);
      const run = getRun(runId);
      assert.ok(run);
      assert.equal(run.status, "cancelled");
    });

    it("sets non-terminal steps to 'failed'", () => {
      const runId = createRun(multiYaml, "test task");
      cancelRun(runId);
      const steps = getRunSteps(runId);
      for (const step of steps) {
        assert.equal(step.status, "failed");
      }
    });

    it("leaves 'done' steps unchanged", () => {
      const runId = createRun(multiYaml, "test task");
      const steps = getRunSteps(runId);
      const step1 = steps.find((s) => s.step_id === "step-1")!;

      // Manually mark step-1 as done
      setStepStatus(step1.id, "done");

      cancelRun(runId);

      const updatedSteps = getRunSteps(runId);
      const updatedStep1 = updatedSteps.find((s) => s.step_id === "step-1")!;
      const updatedStep2 = updatedSteps.find((s) => s.step_id === "step-2")!;

      assert.equal(updatedStep1.status, "done", "done step should stay done");
      assert.equal(updatedStep2.status, "failed", "waiting step should become failed");
    });
  });

  // ── advancePipeline ────────────────────────────────────────────

  describe("advancePipeline", () => {
    it("promotes waiting steps to pending when deps are done", () => {
      const runId = createRun(multiYaml, "test task");
      const steps = getRunSteps(runId);
      const step1 = steps.find((s) => s.step_id === "step-1")!;

      // Mark step-1 as done
      setStepStatus(step1.id, "done");

      advancePipeline(runId);

      const updated = getRunSteps(runId);
      const step2 = updated.find((s) => s.step_id === "step-2")!;
      assert.equal(step2.status, "pending", "step-2 should be promoted to pending");
    });

    it("does not promote waiting steps when deps are not done", () => {
      const runId = createRun(multiYaml, "test task");

      // step-1 is still pending, not done
      advancePipeline(runId);

      const steps = getRunSteps(runId);
      const step2 = steps.find((s) => s.step_id === "step-2")!;
      assert.equal(step2.status, "waiting", "step-2 should remain waiting");
    });

    it("marks run as 'completed' when all steps are done", () => {
      const runId = createRun(multiYaml, "test task");
      const steps = getRunSteps(runId);

      // Mark both steps as done
      for (const step of steps) {
        setStepStatus(step.id, "done");
      }

      advancePipeline(runId);

      const run = getRun(runId);
      assert.ok(run);
      assert.equal(run.status, "completed");
    });

    it("marks run as 'failed' when any step failed and all steps are terminal", () => {
      const runId = createRun(multiYaml, "test task");
      const steps = getRunSteps(runId);
      const step1 = steps.find((s) => s.step_id === "step-1")!;
      const step2 = steps.find((s) => s.step_id === "step-2")!;

      // step-1 done, step-2 failed
      setStepStatus(step1.id, "done");
      setStepStatus(step2.id, "failed");

      advancePipeline(runId);

      const run = getRun(runId);
      assert.ok(run);
      assert.equal(run.status, "failed");
    });

    it("skips terminal runs (completed)", () => {
      const runId = createRun(simpleYaml, "test task");
      setRunStatus(runId, "completed");

      // Should be a no-op -- no errors thrown
      advancePipeline(runId);

      const run = getRun(runId);
      assert.ok(run);
      assert.equal(run.status, "completed");
    });

    it("skips terminal runs (cancelled)", () => {
      const runId = createRun(simpleYaml, "test task");
      setRunStatus(runId, "cancelled");

      advancePipeline(runId);

      const run = getRun(runId);
      assert.ok(run);
      assert.equal(run.status, "cancelled");
    });

    it("skips terminal runs (failed)", () => {
      const runId = createRun(simpleYaml, "test task");
      setRunStatus(runId, "failed");

      advancePipeline(runId);

      const run = getRun(runId);
      assert.ok(run);
      assert.equal(run.status, "failed");
    });

    it("promotes waiting step with no deps to pending", () => {
      const runId = createRun(simpleYaml, "test task");
      const steps = getRunSteps(runId);

      // Force step to waiting even though it has no deps (edge case)
      setStepStatus(steps[0].id, "waiting");

      advancePipeline(runId);

      const updated = getRunSteps(runId);
      assert.equal(updated[0].status, "pending");
    });

    it("handles chained dependencies (three-step pipeline)", () => {
      const runId = createRun(threeStepYaml, "test task");
      const steps = getRunSteps(runId);
      const step1 = steps.find((s) => s.step_id === "step-1")!;

      // Initially: step-1 pending, step-2 waiting, step-3 waiting
      assert.equal(step1.status, "pending");
      assert.equal(steps.find((s) => s.step_id === "step-2")!.status, "waiting");
      assert.equal(steps.find((s) => s.step_id === "step-3")!.status, "waiting");

      // Complete step-1 and advance
      setStepStatus(step1.id, "done");
      advancePipeline(runId);

      const after1 = getRunSteps(runId);
      assert.equal(
        after1.find((s) => s.step_id === "step-2")!.status,
        "pending",
        "step-2 should be promoted"
      );
      assert.equal(
        after1.find((s) => s.step_id === "step-3")!.status,
        "waiting",
        "step-3 should still wait (step-2 not done yet)"
      );

      // Complete step-2 and advance again
      const step2Row = after1.find((s) => s.step_id === "step-2")!;
      setStepStatus(step2Row.id, "done");
      advancePipeline(runId);

      const after2 = getRunSteps(runId);
      assert.equal(
        after2.find((s) => s.step_id === "step-3")!.status,
        "pending",
        "step-3 should now be promoted"
      );
    });

    it("does not mark run complete when non-terminal steps remain", () => {
      const runId = createRun(multiYaml, "test task");
      const steps = getRunSteps(runId);
      const step1 = steps.find((s) => s.step_id === "step-1")!;

      // step-1 done, step-2 still waiting -- advance promotes step-2 to pending
      setStepStatus(step1.id, "done");
      advancePipeline(runId);

      const run = getRun(runId);
      assert.ok(run);
      assert.equal(run.status, "running", "run should still be running");
    });

    it("is a no-op for nonexistent run", () => {
      // Should not throw
      advancePipeline("nonexistent-run-id");
    });

    it("does not promote verify targets when their loop step is not done", () => {
      const runId = createRun(verifyYaml, "test task");
      const steps = getRunSteps(runId);

      const implement = steps.find((s) => s.step_id === "implement")!;
      const verify = steps.find((s) => s.step_id === "verify")!;

      // verify starts as waiting (verify target)
      assert.equal(verify.status, "waiting");
      // implement starts as pending (no deps)
      assert.equal(implement.status, "pending");

      // Advance pipeline — should NOT promote verify
      advancePipeline(runId);

      const updated = getRunSteps(runId);
      const updatedVerify = updated.find((s) => s.step_id === "verify")!;
      assert.equal(
        updatedVerify.status,
        "waiting",
        "verify target should stay waiting until activated by loop"
      );
    });
  });
});
