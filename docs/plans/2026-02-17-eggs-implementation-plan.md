# Eggs Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build Eggs — a standalone TypeScript CLI for multi-agent orchestration + quality enforcement.

**Architecture:** Two-layer system (orchestration + enforcement) backed by SQLite, with YAML workflow definitions and a pluggable agent backend. See `docs/plans/2026-02-17-eggs-design.md` for full design.

**Tech Stack:** TypeScript, Node.js 22+, `node:sqlite`, `yaml` parser

**Reference:** `antfarm-study/` contains the Antfarm source code for pattern reference. Steal patterns, not code.

---

## Phase 1: Foundation (Skeleton + State Machine)

Build the project scaffold and the SQLite state machine that everything else sits on.

### Task 1: Project Scaffold

**Files:**
- Create: `eggs/package.json`
- Create: `eggs/tsconfig.json`
- Create: `eggs/src/cli/cli.ts` (entry point with shebang)
- Create: `eggs/src/db.ts`

**Steps:**
1. Create `eggs/` directory at workspace root
2. Initialize `package.json`: name "eggs", type "module", engines node>=22, bin points to `dist/cli/cli.ts`, scripts for build/start, deps: `yaml`
3. Create `tsconfig.json`: strict, ESM, target ES2022, outDir dist, rootDir src
4. Create `src/cli/cli.ts`: shebang, `node:sqlite` import check (like Antfarm), print usage stub
5. Create `src/db.ts`: `getDb()` function using `node:sqlite` DatabaseSync, WAL mode, foreign keys on, `migrate()` function
6. `npm install && npm run build`
7. Verify `node dist/cli/cli.js --help` prints usage
8. Commit: `feat: eggs project scaffold with SQLite foundation`

### Task 2: Database Schema

**Files:**
- Modify: `eggs/src/db.ts`

**Steps:**
1. Add `runs` table creation to `migrate()` — id, workflow_id, task, status, context, repo_path, branch, created_at, updated_at
2. Add `steps` table — id, run_id, step_id, agent_id, depends_on, input_template, expects, status, type, loop_config, output, retry_count, max_retries, abandoned_count, current_story_id, created_at, updated_at
3. Add `stories` table — id, run_id, story_index, story_id, title, description, acceptance_criteria, status, output, retry_count, max_retries, created_at, updated_at
4. Add `medic_checks` table — id, checked_at, issues_found, actions_taken, summary, details
5. Add `harness_gaps` table — id, issue_ref, description, created_at, resolved_at, sla_days
6. Write tests: verify tables exist after migration, verify WAL mode, verify idempotent migration
7. Commit: `feat: SQLite schema — runs, steps, stories, medic, harness gaps`

### Task 3: Types

**Files:**
- Create: `eggs/src/types.ts`

**Steps:**
1. Define all TypeScript types from design doc: AgentRole, WorkflowAgent, WorkflowStep, LoopConfig, WorkflowSpec, Story, StepResult, etc.
2. Define AgentBackend interface
3. Commit: `feat: core type definitions`

---

## Phase 2: Workflow Engine (Load + Run + Advance)

### Task 4: Workflow YAML Loader

**Files:**
- Create: `eggs/src/workflow/loader.ts`
- Create: `eggs/workflows/feature-dev/workflow.yml` (the first bundled workflow)

**Steps:**
1. Parse YAML workflow files into WorkflowSpec
2. Validate required fields (id, agents, steps)
3. Validate dependency graph: no cycles, all depends_on references exist
4. Create the feature-dev workflow.yml (adapt from Antfarm's, our own prompts)
5. Tests: valid workflow loads, missing fields rejected, cycle detection works
6. Commit: `feat: workflow YAML loader with validation`

### Task 5: Template Engine

**Files:**
- Create: `eggs/src/lib/template.ts`

**Steps:**
1. `resolveTemplate(template, context)` — replace `{{key}}` with context values
2. `parseOutputKeyValues(output)` — parse `KEY: value` lines from agent output (multi-line support)
3. `parseStoriesJson(output)` — extract and validate STORIES_JSON from planner output
4. Tests: template resolution, missing vars get `[missing: key]`, KEY: VALUE parsing, STORIES_JSON parsing
5. Commit: `feat: template engine — variable resolution + output parsing`

### Task 6: Run Creation

**Files:**
- Create: `eggs/src/engine/run.ts`

**Steps:**
1. `createRun(workflowId, task)` — load workflow, insert run + steps into DB, first step(s) with no dependencies set to `pending`
2. Steps with `depends_on` start as `waiting`
3. Verify-each trigger steps start as `waiting` (activated by loop completion)
4. Tests: run created with correct steps, dependency-free steps start pending, others start waiting
5. Commit: `feat: run creation with dependency-aware step initialization`

### Task 7: Pipeline Advancement

**Files:**
- Create: `eggs/src/engine/pipeline.ts`

**Steps:**
1. `advancePipeline(runId)` — find all `waiting` steps whose `depends_on` are ALL `done`, promote to `pending`. If no waiting steps and no incomplete steps, mark run `completed`.
2. Guard against advancing failed/cancelled runs
3. Tests: single step advances, parallel steps both become pending when shared dependency completes, run completes when all done, failed run can't advance
4. Commit: `feat: dependency-graph pipeline advancement`

### Task 8: Step Operations (peek/claim/complete/fail)

**Files:**
- Create: `eggs/src/engine/step-ops.ts`

**Steps:**
1. `peekStep(agentId)` — COUNT query, return HAS_WORK/NO_WORK
2. `claimStep(agentId)` — find pending step for agent, resolve template, set to running, return resolved input
3. `completeStep(stepId, output)` — parse KEY: VALUE, merge context, parse STORIES_JSON if present, mark done, call advancePipeline
4. `failStep(stepId, error)` — increment retry, reset to pending or mark failed if exhausted
5. Tests for each operation
6. Commit: `feat: step operations — peek, claim, complete, fail`

### Task 9: Loop Steps + Verify-Each

**Files:**
- Modify: `eggs/src/engine/step-ops.ts`

**Steps:**
1. Loop claim logic: find next pending story, set to running, inject story context vars
2. Loop complete logic: mark story done, if verify_each → set verify step to pending, else check for more stories
3. Verify-each completion: STATUS done → clear feedback, continue loop. STATUS retry → reset story to pending, inject feedback
4. `checkLoopContinuation()` — more stories → loop step back to pending. All done → mark done, advance pipeline.
5. Tests: story iteration, verify-each pass/fail/retry, loop completion triggers advance
6. Commit: `feat: loop steps with verify-each pattern`

---

## Phase 3: Agent Backend + CLI

### Task 10: Agent Backend Interface + OpenClaw Implementation

**Files:**
- Create: `eggs/src/backends/interface.ts`
- Create: `eggs/src/backends/openclaw.ts`

**Steps:**
1. Define AgentBackend interface (spawn method)
2. OpenClawBackend: shell out to `openclaw sessions spawn` with agent ID, prompt, model, timeout
3. Parse output from spawned session
4. Commit: `feat: pluggable agent backend with OpenClaw implementation`

### Task 11: CLI Commands

**Files:**
- Modify: `eggs/src/cli/cli.ts`

**Steps:**
1. Wire up all CLI commands from design: run, status, runs, resume, stop, step peek/claim/complete/fail
2. `eggs run <workflow> "<task>"` — calls createRun, starts crons or spawns first agent
3. `eggs status <query>` — query runs/steps, display progress
4. `eggs step peek/claim/complete/fail` — wire to step-ops
5. Test CLI arg parsing
6. Commit: `feat: CLI commands — workflow lifecycle + step operations`

---

## Phase 4: Enforcement Layer

### Task 12: eggs.json Contract + Risk Tier Computation

**Files:**
- Create: `eggs/src/enforce/contract.ts`
- Create: `eggs/src/enforce/risk-tier.ts`

**Steps:**
1. Load and validate `eggs.json` from target repo
2. `computeRiskTier(changedFiles, contract)` — glob match against tier rules, highest wins
3. `eggs init` command — generate starter eggs.json
4. `eggs tier <files...>` command — print computed tier
5. Tests: tier computation with various file patterns, highest-tier-wins logic
6. Commit: `feat: eggs.json contract + risk tier computation`

### Task 13: Preflight Gate

**Files:**
- Create: `eggs/src/enforce/gate.ts`

**Steps:**
1. `runPreflightGate(prUrl, contract)` — compute tier, check required checks, verify review state
2. SHA-pinned validation: check that evidence matches current PR head
3. `eggs gate <pr-url>` CLI command
4. Tests: gate passes when all checks met, blocks when missing, blocks on stale SHA
5. Commit: `feat: preflight gate with SHA-pinned review validation`

### Task 14: Evidence Manifests

**Files:**
- Create: `eggs/src/enforce/evidence.ts`

**Steps:**
1. Evidence manifest schema: sha, timestamp, flows with status/screenshot/assertions
2. `validateEvidence(manifest, requiredFlows, currentSha)` — check freshness, required flows present, SHA match
3. `eggs evidence <pr-url>` CLI command
4. Tests: valid evidence passes, stale SHA rejected, missing flows rejected
5. Commit: `feat: evidence manifest validation`

---

## Phase 5: Health + Recovery

### Task 15: Medic Watchdog

**Files:**
- Create: `eggs/src/medic/medic.ts`
- Create: `eggs/src/medic/checks.ts`

**Steps:**
1. Stuck step detection (running too long → reset to pending)
2. Zombie run detection (all steps terminal, run still running)
3. Abandoned step tracking (separate from retry count)
4. Auto-remediation where safe
5. `eggs medic run` and `eggs medic status` CLI commands
6. Tests: stuck step reset, zombie run detection, abandon count tracking
7. Commit: `feat: medic watchdog — health checks + auto-remediation`

### Task 16: Harness Gap Tracking

**Files:**
- Create: `eggs/src/enforce/harness-gaps.ts`

**Steps:**
1. CRUD for harness_gaps table
2. `eggs gap add "<description>"` — create gap
3. `eggs gap list` — show open gaps with SLA status
4. `eggs gap close <id>` — mark resolved
5. Commit: `feat: harness gap tracking`

---

## Phase 6: Bundled Workflows + Agent Prompts

### Task 17: feature-dev Workflow

**Files:**
- Create: `eggs/workflows/feature-dev/workflow.yml`
- Create: `eggs/workflows/feature-dev/agents/planner/AGENTS.md`
- Create: `eggs/workflows/feature-dev/agents/developer/AGENTS.md`
- Create: `eggs/workflows/feature-dev/agents/verifier/AGENTS.md`
- Create: `eggs/workflows/feature-dev/agents/tester/AGENTS.md`
- Create: `eggs/workflows/feature-dev/agents/reviewer/AGENTS.md`

**Steps:**
1. Write workflow.yml with all 7 steps (plan, setup, implement, verify, test, review, pr)
2. Write agent prompt files (adapt from Antfarm patterns, our own voice)
3. End-to-end test: dry-run workflow loading + step creation
4. Commit: `feat: feature-dev workflow — 7 agents, verify-each, parallel review`

### Task 18: bug-fix + security-audit Workflows

**Files:**
- Create: `eggs/workflows/bug-fix/workflow.yml` + agent files
- Create: `eggs/workflows/security-audit/workflow.yml` + agent files

**Steps:**
1. Write bug-fix workflow (6 steps: triage, investigate, setup, fix, verify, pr)
2. Write security-audit workflow (7 steps: scan, prioritize, setup, fix, verify, test, pr)
3. Commit: `feat: bug-fix + security-audit bundled workflows`

---

## Build Order Summary

```
Phase 1: Foundation        — scaffold, schema, types
Phase 2: Workflow Engine   — loader, templates, run, pipeline, step-ops, loops
Phase 3: Agent + CLI       — backend interface, CLI commands
Phase 4: Enforcement       — contract, risk tiers, gate, evidence
Phase 5: Health            — medic, harness gaps
Phase 6: Workflows         — bundled workflow definitions + agent prompts
```

Each phase delivers a testable, working slice. Phase 1-3 gives you a working orchestrator. Phase 4 adds enforcement. Phase 5 adds self-healing. Phase 6 gives you ready-to-run workflows.
