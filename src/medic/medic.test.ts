import { describe, it, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { getDb, closeDb } from "../db.js";
import { runMedicCheck, getMedicHistory } from "./medic.js";
import {
  checkStuckSteps,
  checkZombieRuns,
  checkAbandonedSteps,
} from "./checks.js";
import {
  addGap,
  listGaps,
  listOpenGaps,
  closeGap,
  getGap,
} from "../enforce/harness-gaps.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type { DatabaseSync } from "node:sqlite";

const TEST_DB = path.join(os.tmpdir(), `eggs-test-medic-${Date.now()}.db`);

function resetDb(): DatabaseSync {
  closeDb();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      fs.unlinkSync(TEST_DB + suffix);
    } catch {
      /* ignore */
    }
  }
  return getDb(TEST_DB);
}

function insertRun(
  db: DatabaseSync,
  id: string,
  status = "running"
) {
  const now = new Date().toISOString();
  db.prepare(
    "INSERT INTO runs (id, workflow_id, task, status, context, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(id, "wf", "task", status, "{}", now, now);
}

function insertStep(
  db: DatabaseSync,
  opts: {
    id: string;
    runId: string;
    status?: string;
    updatedAt?: string;
    abandonedCount?: number;
    stepId?: string;
  }
) {
  const now = opts.updatedAt ?? new Date().toISOString();
  db.prepare(
    `INSERT INTO steps (id, run_id, step_id, agent_id, depends_on, input_template, expects, status, type, loop_config, max_retries, abandoned_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, 2, ?, ?, ?)`
  ).run(
    opts.id,
    opts.runId,
    opts.stepId ?? "s1",
    "agent",
    "input",
    "output",
    opts.status ?? "running",
    "single",
    opts.abandonedCount ?? 0,
    now,
    now
  );
}

after(() => {
  closeDb();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      fs.unlinkSync(TEST_DB + suffix);
    } catch {
      /* ignore */
    }
  }
});

// ── checkStuckSteps ────────────────────────────────────────────────

describe("checkStuckSteps", () => {
  it("returns empty when no stuck steps", () => {
    resetDb();
    const findings = checkStuckSteps(TEST_DB);
    assert.equal(findings.length, 0);
  });

  it("finds step running for more than 30 minutes", () => {
    const db = resetDb();
    insertRun(db, "run-1");
    const oldTime = new Date(Date.now() - 45 * 60 * 1000).toISOString();
    insertStep(db, {
      id: "stuck-step",
      runId: "run-1",
      status: "running",
      updatedAt: oldTime,
    });

    const findings = checkStuckSteps(TEST_DB);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].severity, "warning");
    assert.equal(findings[0].action, "reset_step");
    assert.equal(findings[0].stepId, "stuck-step");
  });

  it("ignores step running for less than 30 minutes", () => {
    const db = resetDb();
    insertRun(db, "run-1");
    insertStep(db, {
      id: "fresh-step",
      runId: "run-1",
      status: "running",
    });

    const findings = checkStuckSteps(TEST_DB);
    assert.equal(findings.length, 0);
  });

  it("only checks running status", () => {
    const db = resetDb();
    insertRun(db, "run-1");
    const oldTime = new Date(Date.now() - 45 * 60 * 1000).toISOString();
    insertStep(db, {
      id: "done-step",
      runId: "run-1",
      status: "done",
      updatedAt: oldTime,
    });

    const findings = checkStuckSteps(TEST_DB);
    assert.equal(findings.length, 0);
  });
});

// ── checkZombieRuns ────────────────────────────────────────────────

describe("checkZombieRuns", () => {
  it("returns empty when no zombie runs", () => {
    resetDb();
    const findings = checkZombieRuns(TEST_DB);
    assert.equal(findings.length, 0);
  });

  it("finds run with all steps terminal but still running", () => {
    const db = resetDb();
    insertRun(db, "zombie-run", "running");
    insertStep(db, {
      id: "done-step",
      runId: "zombie-run",
      status: "done",
    });
    insertStep(db, {
      id: "failed-step",
      runId: "zombie-run",
      status: "failed",
      stepId: "s2",
    });

    const findings = checkZombieRuns(TEST_DB);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].severity, "critical");
    assert.equal(findings[0].action, "fail_run");
    assert.equal(findings[0].runId, "zombie-run");
  });

  it("ignores run with non-terminal steps", () => {
    const db = resetDb();
    insertRun(db, "active-run", "running");
    insertStep(db, {
      id: "pending-step",
      runId: "active-run",
      status: "pending",
    });

    const findings = checkZombieRuns(TEST_DB);
    assert.equal(findings.length, 0);
  });

  it("ignores completed runs", () => {
    const db = resetDb();
    insertRun(db, "completed-run", "completed");
    insertStep(db, {
      id: "done-step",
      runId: "completed-run",
      status: "done",
    });

    const findings = checkZombieRuns(TEST_DB);
    assert.equal(findings.length, 0);
  });
});

// ── checkAbandonedSteps ────────────────────────────────────────────

describe("checkAbandonedSteps", () => {
  it("returns empty when no abandoned steps", () => {
    resetDb();
    const findings = checkAbandonedSteps(TEST_DB);
    assert.equal(findings.length, 0);
  });

  it("finds step with abandoned_count >= 3", () => {
    const db = resetDb();
    insertRun(db, "run-1");
    insertStep(db, {
      id: "abandoned-step",
      runId: "run-1",
      abandonedCount: 3,
    });

    const findings = checkAbandonedSteps(TEST_DB);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].severity, "warning");
    assert.equal(findings[0].action, "none");
  });

  it("ignores step with abandoned_count < 3", () => {
    const db = resetDb();
    insertRun(db, "run-1");
    insertStep(db, {
      id: "ok-step",
      runId: "run-1",
      abandonedCount: 2,
    });

    const findings = checkAbandonedSteps(TEST_DB);
    assert.equal(findings.length, 0);
  });
});

// ── runMedicCheck ──────────────────────────────────────────────────

describe("runMedicCheck", () => {
  it("returns all clear when no issues", () => {
    resetDb();
    const result = runMedicCheck(TEST_DB);
    assert.equal(result.issuesFound, 0);
    assert.equal(result.actionsTaken, 0);
    assert.equal(result.summary, "All clear");
  });

  it("remediates stuck step", () => {
    const db = resetDb();
    insertRun(db, "run-1");
    const oldTime = new Date(Date.now() - 45 * 60 * 1000).toISOString();
    insertStep(db, {
      id: "stuck",
      runId: "run-1",
      status: "running",
      updatedAt: oldTime,
    });

    const result = runMedicCheck(TEST_DB);
    assert.ok(result.issuesFound > 0);
    assert.ok(result.actionsTaken > 0);

    // Step should be reset to pending
    const step = db
      .prepare("SELECT status, abandoned_count FROM steps WHERE id = ?")
      .get("stuck") as { status: string; abandoned_count: number };
    assert.equal(step.status, "pending");
    assert.equal(step.abandoned_count, 1);
  });

  it("remediates zombie run", () => {
    const db = resetDb();
    insertRun(db, "zombie", "running");
    insertStep(db, {
      id: "done-step",
      runId: "zombie",
      status: "done",
    });

    const result = runMedicCheck(TEST_DB);
    assert.ok(result.actionsTaken > 0);

    const run = db
      .prepare("SELECT status FROM runs WHERE id = ?")
      .get("zombie") as { status: string };
    // All steps done, no failed → completed
    assert.equal(run.status, "completed");
  });

  it("marks zombie run as failed when steps failed", () => {
    const db = resetDb();
    insertRun(db, "zombie-fail", "running");
    insertStep(db, {
      id: "failed-step",
      runId: "zombie-fail",
      status: "failed",
    });

    const result = runMedicCheck(TEST_DB);

    const run = db
      .prepare("SELECT status FROM runs WHERE id = ?")
      .get("zombie-fail") as { status: string };
    assert.equal(run.status, "failed");
  });

  it("records check in medic_checks table", () => {
    const db = resetDb();
    const result = runMedicCheck(TEST_DB);

    const row = db
      .prepare("SELECT * FROM medic_checks WHERE id = ?")
      .get(result.id) as { id: string; summary: string } | undefined;
    assert.ok(row);
    assert.equal(row.id, result.id);
  });
});

// ── getMedicHistory ────────────────────────────────────────────────

describe("getMedicHistory", () => {
  it("returns empty when no checks", () => {
    resetDb();
    const history = getMedicHistory(10, TEST_DB);
    assert.equal(history.length, 0);
  });

  it("returns checks ordered by date DESC", () => {
    resetDb();
    runMedicCheck(TEST_DB);
    runMedicCheck(TEST_DB);
    runMedicCheck(TEST_DB);

    const history = getMedicHistory(10, TEST_DB);
    assert.equal(history.length, 3);
    // Most recent first
    assert.ok(history[0].checkedAt >= history[1].checkedAt);
  });

  it("respects limit", () => {
    resetDb();
    runMedicCheck(TEST_DB);
    runMedicCheck(TEST_DB);
    runMedicCheck(TEST_DB);

    const history = getMedicHistory(2, TEST_DB);
    assert.equal(history.length, 2);
  });
});

// ── Harness Gaps ──────────────────────────────────────────────────

describe("Harness Gaps", () => {
  beforeEach(() => {
    resetDb();
  });

  it("addGap creates a gap and returns id", () => {
    const id = addGap("Missing login flow tests", undefined, undefined, TEST_DB);
    assert.ok(id);
    assert.ok(typeof id === "string");
  });

  it("addGap stores issueRef and slaDays", () => {
    const id = addGap("Bug #42", "GH-42", 7, TEST_DB);
    const gap = getGap(id, TEST_DB);
    assert.ok(gap);
    assert.equal(gap.issueRef, "GH-42");
    assert.equal(gap.slaDays, 7);
  });

  it("getGap returns the created gap", () => {
    const id = addGap("Test gap", undefined, undefined, TEST_DB);
    const gap = getGap(id, TEST_DB);
    assert.ok(gap);
    assert.equal(gap.id, id);
    assert.equal(gap.description, "Test gap");
    assert.equal(gap.resolvedAt, null);
  });

  it("getGap returns undefined for nonexistent", () => {
    const gap = getGap("nonexistent", TEST_DB);
    assert.equal(gap, undefined);
  });

  it("listGaps returns all gaps", () => {
    addGap("Gap 1", undefined, undefined, TEST_DB);
    addGap("Gap 2", undefined, undefined, TEST_DB);
    const gaps = listGaps(TEST_DB);
    assert.equal(gaps.length, 2);
  });

  it("listOpenGaps only returns unresolved", () => {
    const id1 = addGap("Open gap", undefined, undefined, TEST_DB);
    const id2 = addGap("Closed gap", undefined, undefined, TEST_DB);
    closeGap(id2, TEST_DB);

    const open = listOpenGaps(TEST_DB);
    assert.equal(open.length, 1);
    assert.equal(open[0].id, id1);
  });

  it("closeGap sets resolvedAt", () => {
    const id = addGap("Gap to close", undefined, undefined, TEST_DB);
    closeGap(id, TEST_DB);

    const gap = getGap(id, TEST_DB);
    assert.ok(gap);
    assert.ok(gap.resolvedAt);
  });

  it("closed gap excluded from listOpenGaps", () => {
    const id = addGap("Gap", undefined, undefined, TEST_DB);
    closeGap(id, TEST_DB);
    const open = listOpenGaps(TEST_DB);
    assert.equal(open.length, 0);
  });
});
