#!/usr/bin/env node

// Runtime check: node:sqlite requires Node.js >= 22
try {
  await import("node:sqlite");
} catch {
  console.error(
    `Error: node:sqlite is not available.\n\n` +
      `Eggs requires Node.js >= 22 with native SQLite support.\n` +
      `Check: node -e "require('node:sqlite')"\n`
  );
  process.exit(1);
}

import { createRun, getRun, getRunSteps, cancelRun } from "../engine/run.js";
import { advancePipeline } from "../engine/pipeline.js";
import { peekStep, claimStep, completeStep, failStep } from "../engine/step-ops.js";
import { claimLoopStory, completeLoopStory, handleVerifyResult } from "../engine/loop.js";
import { getDb } from "../db.js";
import {
  loadContract,
  createDefaultContract,
  writeContract,
} from "../enforce/contract.js";
import { computeRiskTier } from "../enforce/risk-tier.js";
import { runPreflightGate } from "../enforce/gate.js";
import { validateEvidence } from "../enforce/evidence.js";
import { runMedicCheck, getMedicHistory } from "../medic/medic.js";

function printUsage() {
  process.stdout.write(
    [
      "eggs — multi-agent orchestration + quality enforcement",
      "",
      "Usage:",
      "  eggs run <workflow> <task>         Start a workflow run",
      "  eggs status [<run-id>]             Check run status",
      "  eggs runs                          List all runs",
      "  eggs stop <run-id>                 Cancel a running workflow",
      "",
      "  eggs step peek <agent-id>          Check for pending work",
      "  eggs step claim <agent-id>         Claim pending step",
      '  eggs step complete <step-id>       Complete step (pipe output via stdin)',
      '  eggs step fail <step-id> "<error>" Fail step with retry logic',
      "",
      "  eggs loop claim <step-id>          Claim next story for a loop step",
      "  eggs loop complete <step-id> <story-id>  Complete a loop story (pipe output via stdin)",
      "  eggs loop verify <verify-id> <loop-id> <done|retry> [feedback]  Report verify result",
      "",
      "  eggs init [--path <dir>]           Create eggs.json in current repo",
      "  eggs tier [<file>...]              Compute risk tier for files",
      "",
      "  eggs medic run                     Run health check now",
      "  eggs medic history                 Show recent health checks",
      "",
      "  eggs version                       Show installed version",
      "",
    ].join("\n") + "\n"
  );
}

// ── Workflow Lifecycle ──────────────────────────────────────────────

function cmdRun(args: string[]) {
  const workflowPath = args[1];
  const task = args[2];
  if (!workflowPath || !task) {
    console.error("Usage: eggs run <workflow.yml> <task>");
    process.exit(1);
  }
  const runId = createRun(workflowPath, task, process.cwd());
  const steps = getRunSteps(runId);
  console.log(`Run created: ${runId}`);
  console.log(`  workflow: ${workflowPath}`);
  console.log(`  steps: ${steps.length}`);
  const pending = steps.filter((s) => s.status === "pending").length;
  const waiting = steps.filter((s) => s.status === "waiting").length;
  console.log(`  pending: ${pending}, waiting: ${waiting}`);
}

function cmdStatus(args: string[]) {
  const runId = args[1];
  if (!runId) {
    // Show most recent run
    const db = getDb();
    const row = db
      .prepare("SELECT * FROM runs ORDER BY created_at DESC LIMIT 1")
      .get() as { id: string; workflow_id: string; task: string; status: string; created_at: string } | undefined;
    if (!row) {
      console.log("No runs found.");
      return;
    }
    printRunStatus(row.id);
    return;
  }
  printRunStatus(runId);
}

function printRunStatus(runId: string) {
  const run = getRun(runId);
  if (!run) {
    console.error(`Run not found: ${runId}`);
    process.exit(1);
  }
  console.log(`Run: ${run.id}`);
  console.log(`  workflow: ${run.workflow_id}`);
  console.log(`  task: ${run.task}`);
  console.log(`  status: ${run.status}`);
  console.log(`  created: ${run.created_at}`);

  const steps = getRunSteps(runId);
  console.log(`  steps:`);
  for (const step of steps) {
    const story = step.current_story_id ? ` (story: ${step.current_story_id})` : "";
    console.log(`    ${step.step_id} [${step.status}] agent=${step.agent_id}${story}`);
  }
}

function cmdRuns() {
  const db = getDb();
  const rows = db
    .prepare("SELECT id, workflow_id, task, status, created_at FROM runs ORDER BY created_at DESC LIMIT 20")
    .all() as Array<{ id: string; workflow_id: string; task: string; status: string; created_at: string }>;

  if (rows.length === 0) {
    console.log("No runs found.");
    return;
  }

  for (const r of rows) {
    const shortId = r.id.slice(0, 8);
    console.log(`${shortId}  ${r.status.padEnd(10)}  ${r.workflow_id}  "${r.task}"  ${r.created_at}`);
  }
}

function cmdStop(args: string[]) {
  const runId = args[1];
  if (!runId) {
    console.error("Usage: eggs stop <run-id>");
    process.exit(1);
  }
  const run = getRun(runId);
  if (!run) {
    console.error(`Run not found: ${runId}`);
    process.exit(1);
  }
  cancelRun(runId);
  console.log(`Run ${runId} cancelled.`);
}

// ── Step Operations ─────────────────────────────────────────────────

async function cmdStep(args: string[]) {
  const sub = args[1];
  if (!sub) {
    console.error("Usage: eggs step <peek|claim|complete|fail> ...");
    process.exit(1);
  }

  switch (sub) {
    case "peek": {
      const agentId = args[2];
      if (!agentId) {
        console.error("Usage: eggs step peek <agent-id>");
        process.exit(1);
      }
      const result = peekStep(agentId);
      console.log(JSON.stringify(result));
      break;
    }
    case "claim": {
      const agentId = args[2];
      if (!agentId) {
        console.error("Usage: eggs step claim <agent-id>");
        process.exit(1);
      }
      const result = claimStep(agentId);
      if (!result) {
        console.log(JSON.stringify({ status: "NO_WORK" }));
      } else {
        console.log(JSON.stringify(result));
      }
      break;
    }
    case "complete": {
      const stepRowId = args[2];
      if (!stepRowId) {
        console.error("Usage: eggs step complete <step-row-id> (pipe output via stdin)");
        process.exit(1);
      }
      // Read output from stdin
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) {
        chunks.push(chunk as Buffer);
      }
      const output = Buffer.concat(chunks).toString("utf-8");
      completeStep(stepRowId, output);
      console.log(`Step ${stepRowId} completed.`);
      break;
    }
    case "fail": {
      const stepRowId = args[2];
      const error = args[3];
      if (!stepRowId || !error) {
        console.error('Usage: eggs step fail <step-row-id> "<error>"');
        process.exit(1);
      }
      failStep(stepRowId, error);
      console.log(`Step ${stepRowId} failed.`);
      break;
    }
    default:
      console.error(`Unknown step command: ${sub}`);
      process.exit(1);
  }
}

// ── Loop Operations ─────────────────────────────────────────────────

async function cmdLoop(args: string[]) {
  const sub = args[1];
  if (!sub) {
    console.error("Usage: eggs loop <claim|complete|verify> ...");
    process.exit(1);
  }

  switch (sub) {
    case "claim": {
      const stepRowId = args[2];
      if (!stepRowId) {
        console.error("Usage: eggs loop claim <step-row-id>");
        process.exit(1);
      }
      const result = claimLoopStory(stepRowId);
      if (!result) {
        console.log(JSON.stringify({ status: "NO_STORIES" }));
      } else {
        console.log(JSON.stringify(result));
      }
      break;
    }
    case "complete": {
      const stepRowId = args[2];
      const storyId = args[3];
      if (!stepRowId || !storyId) {
        console.error("Usage: eggs loop complete <step-row-id> <story-id> (pipe output via stdin)");
        process.exit(1);
      }
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) {
        chunks.push(chunk as Buffer);
      }
      const output = Buffer.concat(chunks).toString("utf-8");
      completeLoopStory(stepRowId, storyId, output);
      console.log(`Story ${storyId} completed.`);
      break;
    }
    case "verify": {
      const verifyStepRowId = args[2];
      const loopStepRowId = args[3];
      const status = args[4] as "done" | "retry";
      const feedback = args[5];
      if (!verifyStepRowId || !loopStepRowId || !status) {
        console.error("Usage: eggs loop verify <verify-step-id> <loop-step-id> <done|retry> [feedback]");
        process.exit(1);
      }
      if (status !== "done" && status !== "retry") {
        console.error("Status must be 'done' or 'retry'");
        process.exit(1);
      }
      handleVerifyResult(verifyStepRowId, loopStepRowId, status, feedback);
      console.log(`Verify result: ${status}`);
      break;
    }
    default:
      console.error(`Unknown loop command: ${sub}`);
      process.exit(1);
  }
}

// ── Enforcement ─────────────────────────────────────────────────────

function cmdInit(args: string[]) {
  let repoPath = process.cwd();
  const pathIdx = args.indexOf("--path");
  if (pathIdx !== -1 && args[pathIdx + 1]) {
    repoPath = args[pathIdx + 1];
  }
  const contract = createDefaultContract();
  writeContract(repoPath, contract);
  console.log(`Created eggs.json in ${repoPath}`);
}

function cmdTier(args: string[]) {
  const files = args.slice(1);
  if (files.length === 0) {
    console.error("Usage: eggs tier <file> [<file>...]");
    process.exit(1);
  }
  let contract;
  try {
    contract = loadContract(process.cwd());
  } catch {
    console.error("No eggs.json found. Run 'eggs init' first.");
    process.exit(1);
  }
  const tier = computeRiskTier(files, contract);
  console.log(tier);
}

// ── Medic ───────────────────────────────────────────────────────────

function cmdMedic(args: string[]) {
  const sub = args[1];
  if (!sub) {
    console.error("Usage: eggs medic <run|history>");
    process.exit(1);
  }

  switch (sub) {
    case "run": {
      const result = runMedicCheck();
      console.log(`Medic check: ${result.summary}`);
      if (result.findings.length > 0) {
        for (const f of result.findings) {
          const remediated = f.remediated ? " [remediated]" : "";
          console.log(`  ${f.severity}: ${f.message}${remediated}`);
        }
      }
      break;
    }
    case "history":
    case "status": {
      const limit = args[2] ? parseInt(args[2], 10) : 10;
      const history = getMedicHistory(limit);
      if (history.length === 0) {
        console.log("No medic checks recorded.");
        return;
      }
      for (const h of history) {
        console.log(`${h.checkedAt}  issues=${h.issuesFound} actions=${h.actionsTaken}  ${h.summary}`);
      }
      break;
    }
    default:
      console.error(`Unknown medic command: ${sub}`);
      process.exit(1);
  }
}

// ── Main ────────────────────────────────────────────────────────────

async function main() {
  const args = process.argv.slice(2);
  const [group] = args;

  if (!group || group === "--help" || group === "-h") {
    printUsage();
    return;
  }

  if (group === "version" || group === "--version" || group === "-v") {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const { dirname, join } = await import("node:path");
    const __filename = fileURLToPath(import.meta.url);
    const __dirname = dirname(__filename);
    try {
      const pkg = JSON.parse(
        readFileSync(join(__dirname, "..", "..", "package.json"), "utf-8")
      );
      console.log(`eggs v${pkg.version ?? "unknown"}`);
    } catch {
      console.log("eggs v?");
    }
    return;
  }

  switch (group) {
    case "run":
      cmdRun(args);
      break;
    case "status":
      cmdStatus(args);
      break;
    case "runs":
      cmdRuns();
      break;
    case "stop":
      cmdStop(args);
      break;
    case "step":
      await cmdStep(args);
      break;
    case "loop":
      await cmdLoop(args);
      break;
    case "init":
      cmdInit(args);
      break;
    case "tier":
      cmdTier(args);
      break;
    case "medic":
      cmdMedic(args);
      break;
    default:
      console.error(`Unknown command: ${group}`);
      printUsage();
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
