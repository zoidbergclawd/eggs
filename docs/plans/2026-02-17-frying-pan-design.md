# Frying Pan Design

**Date:** 2026-02-17
**Status:** Approved
**Author:** Jon McBee + Claude Opus 4.6

## Purpose

Frying Pan is the Breakfast Stack's observability and command layer. It provides live monitoring of Eggs workflow runs, post-mortem debugging for failed runs, a command center to kick off new runs, and Bacon (risk-radar) integration to surface risk data alongside execution status.

## Architecture

```
~/.eggs/eggs.db (SQLite)          risk-radar (Bacon)
       \                              /
        \                            /
     [Frying Pan API Server]  ← Fastify + WebSocket
            |          |
     [Web Dashboard]  [TUI]
     Next.js 14        Ink (React for terminals)
     localhost:3000     `frying-pan` CLI
```

**Future (separate project):**
```
[Toast TUI] → converses with user → structured PRD → calls `eggs run`
```

## Project Structure

Standalone repo at `workspace/frying-pan/`, pnpm monorepo:

```
frying-pan/
  packages/
    shared/          # TypeScript types for DB rows, API responses
    api/             # Fastify server + WebSocket + better-sqlite3
    web/             # Next.js 14 dashboard (App Router)
    tui/             # Ink-based terminal UI
  pnpm-workspace.yaml
  tsconfig.json
```

## Components

### 1. Shared Types (`packages/shared/`)

TypeScript interfaces mirroring the Eggs DB schema:

- `Run` — id, workflow_id, task, status, context, repo_path, branch, timestamps
- `Step` — id, run_id, step_id, agent_id, status, type, output, retry_count, max_retries, depends_on, loop_config, current_story_id, timestamps
- `Story` — id, run_id, story_index, story_id, title, description, acceptance_criteria, status, output, retry_count, max_retries, timestamps
- `MedicCheck` — id, checked_at, issues_found, actions_taken, summary, details
- `HarnessGap` — id, issue_ref, description, created_at, resolved_at, sla_days
- API response wrappers, WebSocket event types

### 2. API Server (`packages/api/`)

**Stack:** Fastify + better-sqlite3 + ws (WebSocket)

**Database:** Reads `~/.eggs/eggs.db` (path configurable via `EGGS_DB_PATH` env var).

**REST Endpoints:**

| Method | Path | Description |
|--------|------|-------------|
| GET | `/runs` | List all runs (with pagination, status filter) |
| GET | `/runs/:id` | Run detail with context |
| GET | `/runs/:id/steps` | Steps for a run |
| GET | `/runs/:id/stories` | Stories for a run |
| GET | `/runs/:id/risk` | Bacon risk overlay — risk tier per modified file |
| GET | `/medic` | Recent medic check history |
| GET | `/medic/latest` | Most recent medic check |
| GET | `/gaps` | Open harness gaps |
| POST | `/runs` | Start a new run (workflow path + task) — calls `eggs run` |
| POST | `/runs/:id/cancel` | Cancel a run — calls `eggs stop` |

**WebSocket:** Single `/ws` endpoint. Server polls `eggs.db` every 1-2 seconds for changes and pushes events:

- `run:updated` — run status changed
- `step:updated` — step status changed
- `story:updated` — story status changed
- `medic:check` — new medic check completed

**Bacon Integration:**

The `/runs/:id/risk` endpoint:
1. Reads `repo_path` and `branch` from the run
2. Gets the list of modified files via `git diff main...<branch>` in that repo
3. Loads the `eggs.json` contract from the repo (if present)
4. Calls `computeRiskTier()` from the Eggs enforcement module (imported directly or via `eggs tier`)
5. Returns a file-level risk breakdown: `{ files: [{ path, riskTier }], summary: { high: N, medium: N, low: N } }`

### 3. Web Dashboard (`packages/web/`)

**Stack:** Next.js 14 (App Router), Tailwind CSS, Radix UI

**Views:**

**a) Dashboard (default — `/`)**
- Live run list, sorted by most recent
- Each run shows: short ID, workflow name, task (truncated), status badge, created timestamp, step progress (e.g., "4/7 steps done")
- Auto-refreshes via WebSocket
- Status badges color-coded: running (blue pulse), completed (green), failed (red), cancelled (gray)
- Risk summary badge per run (if Bacon data available): "2 high-risk files"

**b) Run Detail (`/runs/:id`)**
- Pipeline DAG visualization — steps as nodes, dependencies as edges
- Each node shows: step name, agent, status, retry count
- Step status color-coded same as runs
- Click a step → slide-out panel with:
  - Full output (scrollable, monospace)
  - Retry history (each attempt with timestamp + output/error)
  - Story list (for loop steps) with individual story status
- Bacon risk panel: list of modified files with risk tier indicators
- Run context (key-value pairs extracted from agent outputs)

**c) Command Center (`/command`)**
- Workflow selector (dropdown of available workflow YMLs)
- Task input (textarea for describing the task)
- "Start Run" button → POST /runs
- Optional: repo path and branch inputs

**d) Medic (`/medic`)**
- Recent health check history
- Findings with severity badges
- Open harness gaps with SLA countdown

### 4. TUI (`packages/tui/`)

**Stack:** Ink (React for terminals)

**Commands:**

```
frying-pan                    # Live dashboard (default)
frying-pan watch              # Same as default — live auto-refresh
frying-pan runs               # List recent runs
frying-pan run <id>           # Drill into a specific run
frying-pan start <workflow>   # Start a new run (prompts for task)
frying-pan medic              # Show latest medic status
```

**Live Dashboard Layout:**

```
 Frying Pan                                    17:25:03
 ─────────────────────────────────────────────────────
 RUNS
 31dbf29a  running   feature-dev  "Build Frying Pan..."    4/7
 be405365  failed    feature-dev  "Bus Factor Detector"    3/7
 a1c2d3e4  completed bug-fix      "Fix SQLite bind err"   5/5
 ─────────────────────────────────────────────────────
 ACTIVE: 31dbf29a
 plan     [done]     planner    0 retries
 setup    [done]     setup      0 retries
 impl     [running]  developer  story 3/5  ███░░
 verify   [waiting]  verifier
 test     [waiting]  tester
 review   [waiting]  reviewer
 pr       [waiting]  developer
 ─────────────────────────────────────────────────────
 RISK: 2 high | 3 medium | 8 low
 MEDIC: all clear (last check 2m ago)
```

**Run Detail Layout (drill-down):**

```
 Run: 31dbf29a | feature-dev | running
 Task: Build Frying Pan Dashboard
 ─────────────────────────────────────────────────────
 Steps:
   plan      [done]     planner    0/2 retries   12s
   setup     [done]     setup      0/2 retries    8s
   implement [running]  developer  story 3/5
     Story 1: API types          [done]    0 retries
     Story 2: REST endpoints     [done]    1 retry
     Story 3: WebSocket layer    [running]
     Story 4: Dashboard page     [pending]
     Story 5: TUI scaffold       [pending]
   verify    [waiting]  verifier
   test      [waiting]  tester
   review    [waiting]  reviewer
   pr        [waiting]  developer
 ─────────────────────────────────────────────────────
 Press [o] output  [r] risk  [m] medic  [q] quit
```

## Data Flow

```
eggs.db ← Eggs CLI writes (createRun, completeStep, failStep, etc.)
       ↓
Frying Pan API reads (better-sqlite3, 1-2s poll)
       ↓
WebSocket pushes change events
       ↓
Web Dashboard / TUI receives and re-renders
```

**Command center flow:**
```
User clicks "Start Run" in web or `frying-pan start` in TUI
       ↓
POST /runs { workflow, task }
       ↓
API server calls `eggs run <workflow> <task>` via child_process
       ↓
Eggs creates run in DB → API detects new run → pushes to clients
```

## Tech Stack Summary

| Component | Technology |
|-----------|------------|
| Monorepo | pnpm workspaces |
| Shared types | TypeScript |
| API server | Fastify, better-sqlite3, ws |
| Web dashboard | Next.js 14 (App Router), Tailwind CSS, Radix UI |
| TUI | Ink (React for terminals) |
| Risk integration | Eggs enforce module (computeRiskTier) |
| DB access | Read-only on ~/.eggs/eggs.db |

## What's NOT in v1

- Authentication (local-only tool)
- Remote/cloud deployment
- Toast (separate project, separate timeline)
- Multi-machine / distributed Eggs support
- Historical analytics / charting (future — track run success rates over time)

## Success Criteria

1. `frying-pan` command shows live run status, auto-refreshes
2. Web dashboard at localhost:3000 shows run list, drill-down works
3. Can start a new Eggs run from both web and TUI
4. Can see agent output for any step (including failed retries)
5. Risk tier overlay shows on run detail view
6. Medic status visible in both interfaces
