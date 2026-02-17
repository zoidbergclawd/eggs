# Eggs — Multi-Agent Orchestration + Quality Enforcement

**Date:** 2026-02-17
**Status:** Approved
**Author:** Zoidberg + Jon McBee

## Summary

Eggs is a standalone TypeScript CLI that orchestrates multi-agent coding workflows and enforces quality gates before code ships. Two layers, one tool: orchestration (who does the work, in what order) and enforcement (what quality standards must be met before merge).

Standalone project. Not coupled to any specific AI provider or framework. Can target any git repo.

## Prior Art

- **Antfarm** (github.com/snarktank/antfarm) — Multi-agent workflow orchestration for OpenClaw. ~2000 lines of TypeScript. SQLite + cron + YAML workflows. Source studied in `antfarm-study/`.
- **Code Factory** (Ryan Carson) — Repo-level enforcement pattern: risk tiers, SHA-pinned reviews, preflight gates, browser evidence, harness gap tracking.
- **Ralph/Spark Swarm** — Our existing single-agent coding loop. PRD-driven, TDD-enforced, branch-isolated. Python CLI.
- **PROJECT_HARNESS.md** — Our documented Night Watchman supervisor pattern.

Eggs takes the orchestration patterns from Antfarm and the enforcement patterns from Code Factory, built clean-room in TypeScript. Antfarm code stays in `antfarm-study/` as reference only — no code copied.

## Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Standalone vs embedded | Standalone | Orchestration layer shouldn't live inside target repos |
| Language | TypeScript | Matches ecosystem, `node:sqlite` eliminates deps |
| Clean room vs fork | Clean room | Own every line, support parallel steps, enforcement baked in |
| Agent coupling | Pluggable backend | Not locked to OpenClaw — abstract interface |
| Sequential vs parallel | Dependency graph | Steps declare deps, independent steps run concurrently |

## Architecture

```
+---------------------------------------------+
|                  eggs CLI                     |
+----------------------+-----------------------+
|   Layer 1:           |   Layer 2:            |
|   ORCHESTRATION      |   ENFORCEMENT         |
|                      |                       |
|   Workflow engine     |   Risk tiers          |
|   Agent state machine |   Preflight gates     |
|   Story decomposition |   SHA-pinned reviews  |
|   Verify-each loop   |   Evidence manifests  |
|   Two-phase polling  |   Harness gap loop    |
|   Medic watchdog     |   Remediation loop    |
+----------------------+-----------------------+
|              Foundation:                      |
|   SQLite (node:sqlite)  -  YAML workflows    |
|   Cron scheduling  -  Git-based memory       |
|   Template engine ({{var}} interpolation)     |
+---------------------------------------------+
         |                        |
         v                        v
   Target Repo(s)          AI Agent Sessions
   (any git repo)     (openclaw, claude, etc)
```

### Key Architectural Decisions

1. **Not coupled to OpenClaw** — Pluggable `AgentBackend` interface. First implementation targets OpenClaw's `sessions spawn`. Interface supports Claude CLI, Codex, or anything that takes a prompt and returns output.

2. **Two layers, one state store** — Orchestration and enforcement share the same SQLite database. A workflow run tracks both agent work and quality gate status.

3. **Pull-based with push capability** — Agents poll for work (like Antfarm), but the engine can also directly spawn agent sessions. No hard dependency on cron.

4. **Parallel steps** — Unlike Antfarm's strictly sequential pipeline, steps declare dependencies. Independent steps run concurrently.

---

## Layer 1: Orchestration

### Database Schema

Three core tables:

**`runs`**
- `id` TEXT PRIMARY KEY
- `workflow_id` TEXT NOT NULL
- `task` TEXT NOT NULL
- `status` TEXT NOT NULL DEFAULT 'running' — running/completed/failed/cancelled
- `context` TEXT NOT NULL DEFAULT '{}' — JSON blob accumulating step outputs
- `repo_path` TEXT — target repo
- `branch` TEXT — working branch
- `created_at` TEXT NOT NULL
- `updated_at` TEXT NOT NULL

**`steps`**
- `id` TEXT PRIMARY KEY
- `run_id` TEXT NOT NULL REFERENCES runs(id)
- `step_id` TEXT NOT NULL — human-readable ID from workflow YAML
- `agent_id` TEXT NOT NULL
- `depends_on` TEXT — JSON array of step_ids this step waits for
- `input_template` TEXT NOT NULL
- `expects` TEXT NOT NULL
- `status` TEXT NOT NULL DEFAULT 'waiting' — waiting/pending/running/done/failed
- `type` TEXT NOT NULL DEFAULT 'single' — single/loop
- `loop_config` TEXT — JSON for loop steps
- `output` TEXT
- `retry_count` INTEGER DEFAULT 0
- `max_retries` INTEGER DEFAULT 2
- `abandoned_count` INTEGER DEFAULT 0
- `current_story_id` TEXT
- `created_at` TEXT NOT NULL
- `updated_at` TEXT NOT NULL

**`stories`**
- `id` TEXT PRIMARY KEY
- `run_id` TEXT NOT NULL REFERENCES runs(id)
- `story_index` INTEGER NOT NULL
- `story_id` TEXT NOT NULL — human-readable (US-001, etc.)
- `title` TEXT NOT NULL
- `description` TEXT NOT NULL
- `acceptance_criteria` TEXT NOT NULL — JSON array
- `status` TEXT NOT NULL DEFAULT 'pending' — pending/running/done/failed
- `output` TEXT
- `retry_count` INTEGER DEFAULT 0
- `max_retries` INTEGER DEFAULT 2
- `created_at` TEXT NOT NULL
- `updated_at` TEXT NOT NULL

### Pipeline Advancement

Dependency-graph based. `advancePipeline()` promotes ALL steps whose dependencies are satisfied:

```yaml
steps:
  - id: plan
    agent: planner

  - id: setup
    agent: setup
    depends_on: [plan]

  - id: implement
    agent: developer
    depends_on: [setup]
    type: loop
    verify_each: verify

  - id: verify
    agent: verifier
    # Triggered by verify_each, not depends_on

  - id: test
    agent: tester
    depends_on: [implement]

  - id: review
    agent: reviewer
    depends_on: [implement]
    # test and review run IN PARALLEL

  - id: pr
    agent: developer
    depends_on: [test, review]  # waits for BOTH
```

A step becomes `pending` when ALL steps in its `depends_on` list are `done`. Steps with no dependencies and no `verify_each` trigger start as `pending` (first step) or `waiting`.

### Agent Backend Interface

```typescript
interface AgentBackend {
  spawn(params: {
    agentId: string;
    prompt: string;
    model?: string;
    timeoutSeconds?: number;
  }): Promise<{ output: string }>;
}
```

First implementation: `OpenClawBackend` using `openclaw sessions spawn`.

### Two-Phase Polling

1. **Peek** — Single COUNT query against steps table. Returns `HAS_WORK` / `NO_WORK`.
2. **Claim** — Resolve template variables, lock step to `running`, spawn agent session.

Idle agents cost nearly zero tokens.

### Verify-Each Loop

Developer implements story → verifier checks it → pass or retry:

1. Developer completes story → output saved → verifier step set to `pending`
2. Verifier runs with read+exec only (no file writes enforced at tool level)
3. `STATUS: done` → story marked done, developer gets next story
4. `STATUS: retry` → story reset to `pending`, feedback injected into developer's next session
5. Retries exhausted → story failed → run failed → escalate to human

### Context Flow

Template variables (`{{task}}`, `{{repo}}`, `{{branch}}`, `{{changes}}`) flow between steps via the run's `context` JSON blob. Each step's KEY: VALUE output gets merged in. Next step sees all accumulated context.

### Story Decomposition

Planner decomposes a task into max 20 stories. Each sized to fit one context window. Developer gets one story per fresh session with only `progress-{runId}.txt` as memory across sessions.

### Medic Watchdog

Periodic health check (configurable, default 5 min) that catches:
- Stuck steps (running too long → reset to pending, increment abandoned_count)
- Zombie runs (all steps terminal but run still "running")
- Orphaned crons
- Auto-remediates where safe, escalates to human where not

Medic checks logged to `medic_checks` table with findings and actions taken.

---

## Layer 2: Enforcement

### The Contract: eggs.json

Lives in target repo root. Machine-readable, single source of truth:

```json
{
  "version": "1",
  "riskTiers": {
    "high": [
      "src/api/**",
      "src/auth/**",
      "db/schema.*",
      "lib/billing/**"
    ],
    "medium": [
      "src/components/**",
      "src/hooks/**"
    ],
    "low": ["**"]
  },
  "mergePolicy": {
    "high": {
      "requiredChecks": [
        "preflight-gate",
        "verify-agent",
        "tests-pass",
        "browser-evidence"
      ],
      "requireHumanReview": true
    },
    "medium": {
      "requiredChecks": [
        "preflight-gate",
        "verify-agent",
        "tests-pass"
      ]
    },
    "low": {
      "requiredChecks": [
        "preflight-gate",
        "tests-pass"
      ]
    }
  },
  "evidence": {
    "browserFlows": [
      "login",
      "checkout",
      "onboarding"
    ]
  }
}
```

Risk tier computed from changed files. Highest-tier match wins.

### Preflight Gate

Runs BEFORE expensive CI:

1. Compute risk tier from changed files (glob matching against `eggs.json` tiers)
2. Look up required checks for that tier
3. Verify docs drift rules (API changed → docs must be updated)
4. If tier requires code review agent → verify it's been requested
5. Gate fails → block. Don't waste CI minutes.

### SHA-Pinned Review State

Review evidence is only valid when it matches the current PR head commit:

- After any push to PR branch, all review state is invalidated
- Merge blocked until fresh evidence exists for current HEAD
- Enforcement check reads PR head SHA → verifies all required checks reference that exact SHA
- No stale merges, period

### Evidence Manifests

For UI/critical flows, structured proof stored as PR artifacts:

```json
{
  "sha": "abc123",
  "timestamp": "2026-02-17T12:00:00Z",
  "flows": {
    "login": {
      "status": "pass",
      "screenshot": "evidence/login-abc123.png",
      "assertions": ["form renders", "submit succeeds", "redirect to dashboard"]
    }
  }
}
```

Generated by tester agent's browser verification step. Preflight gate validates required flows have fresh evidence for current SHA.

### Remediation Loop

When verifier finds issues:

```
verifier finds problems
  -> structured findings (not just comments)
    -> developer agent auto-patches in-branch
      -> push triggers review rerun
        -> SHA-pinned check ensures fresh review
          -> clean? merge. dirty? loop again.
```

Max 3 remediation cycles before escalating to human.

### Harness Gap Tracking

Production bug that enforcement should have caught:

```
production bug
  -> harness gap issue created
    -> developer agent writes regression test
      -> test added to required evidence
        -> gap closed, tracked with SLA
```

Stored in `harness_gaps` table:
- `id`, `issue_ref`, `description`, `created_at`, `resolved_at`, `sla_days`

### Role-Based Tool Constraints

| Role | Read | Write | Exec | Browse | Purpose |
|------|------|-------|------|--------|---------|
| planner | yes | no | no | no | Decompose tasks only |
| developer | yes | yes | yes | no | Implement and write tests |
| verifier | yes | **no** | yes | yes | Independent verification |
| tester | yes | no | yes | yes | Run tests, capture evidence |
| reviewer | yes | no | yes | yes | Review PRs, approve/reject |

Verifier cannot write files. Structural guarantee, not just a prompt instruction.

---

## CLI Interface

```bash
# Lifecycle
eggs init                              # Create eggs.json in current repo
eggs install                           # Install bundled workflows

# Workflows
eggs run <workflow> "<task>"           # Start a workflow run
eggs status [<query>]                  # Check run status
eggs runs                              # List all runs
eggs resume <run-id>                   # Resume a failed run
eggs stop <run-id>                     # Cancel a running workflow

# Steps (agent-facing)
eggs step peek <agent-id>             # Lightweight work check
eggs step claim <agent-id>            # Claim pending step
eggs step complete <step-id>          # Complete step (stdin for output)
eggs step fail <step-id> "<error>"    # Fail step with retry logic

# Enforcement
eggs gate <pr-url>                     # Run preflight gate against a PR
eggs evidence <pr-url>                 # Check evidence manifest status
eggs tier [<file>...]                  # Compute risk tier for files

# Health
eggs medic run                         # Run health check now
eggs medic status                      # Show health summary
eggs dashboard [--port N]              # Start web dashboard
```

---

## Bundled Workflows

### feature-dev (7 agents)

```
plan -> setup -> implement (loop, verify-each) -> test + review (parallel) -> pr
```

### bug-fix (6 agents)

```
triage -> investigate -> setup -> fix (verify-each) -> test -> pr
```

### security-audit (7 agents)

```
scan -> prioritize -> setup -> fix (loop, verify-each) -> test -> pr
```

Custom workflows defined in YAML following the same schema.

---

## Tech Stack

- **Runtime:** Node.js >= 22 (for `node:sqlite`)
- **Language:** TypeScript
- **Database:** SQLite via `node:sqlite` (zero external deps)
- **Config:** YAML (workflow definitions) + JSON (eggs.json contract)
- **Dependencies:** Minimal — `yaml` parser, that's about it
- **Agent interface:** Pluggable backend, first target OpenClaw `sessions spawn`

---

## What We Stole (and from where)

| Pattern | Source | Our Adaptation |
|---------|--------|----------------|
| SQLite state machine | Antfarm | Same schema, added `depends_on` for parallel steps |
| Two-phase polling | Antfarm | Identical — peek before claim |
| Verify-each loop | Antfarm | Identical — structurally enforced independent verification |
| Story decomposition | Antfarm | Same — max 20 stories, one per fresh session |
| Progress file pattern | Antfarm | Same — `progress-{runId}.txt` with Codebase Patterns section |
| Medic watchdog | Antfarm | Same concept, our implementation |
| Template context flow | Antfarm | Same — KEY: VALUE output merged into run context |
| Risk tiers | Code Factory | Direct adoption |
| SHA-pinned reviews | Code Factory | Direct adoption |
| Preflight gate | Code Factory | Direct adoption |
| Evidence manifests | Code Factory | Direct adoption |
| Remediation loop | Code Factory | Direct adoption |
| Harness gap tracking | Code Factory | Direct adoption |
| Role tool constraints | Antfarm | Same — verifier can't write |
| Parallel steps | **New** | Antfarm is sequential only |
| Pluggable agent backend | **New** | Antfarm is OpenClaw-only |
