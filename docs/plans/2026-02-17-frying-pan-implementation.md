# Frying Pan Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build the Frying Pan — a monorepo containing a shared types package, Fastify API server, Next.js web dashboard, and Ink TUI for monitoring, debugging, and commanding Eggs workflow runs.

**Architecture:** Standalone pnpm monorepo at `workspace/frying-pan/`. API server reads `~/.eggs/eggs.db` via `better-sqlite3`, exposes REST + WebSocket endpoints. Web dashboard and TUI are thin clients consuming the API. Bacon (risk-radar) integration overlays risk tier data on runs.

**Tech Stack:** pnpm workspaces, TypeScript, Fastify, better-sqlite3, ws, Next.js 14, Tailwind CSS, Radix UI, Ink

**Design Doc:** `2026-02-17-frying-pan-design.md`

---

## Task 1: Monorepo Scaffold

**Files:**
- Create: `frying-pan/package.json`
- Create: `frying-pan/pnpm-workspace.yaml`
- Create: `frying-pan/tsconfig.json`
- Create: `frying-pan/.gitignore`
- Create: `frying-pan/packages/shared/package.json`
- Create: `frying-pan/packages/shared/tsconfig.json`
- Create: `frying-pan/packages/api/package.json`
- Create: `frying-pan/packages/api/tsconfig.json`
- Create: `frying-pan/packages/tui/package.json`
- Create: `frying-pan/packages/tui/tsconfig.json`

**Step 1: Initialize git repo and create root files**

```bash
cd /Users/mcbee/.openclaw/workspace
mkdir -p frying-pan && cd frying-pan
git init
```

Root `package.json`:
```json
{
  "name": "frying-pan",
  "version": "0.1.0",
  "private": true,
  "scripts": {
    "build": "pnpm -r build",
    "dev": "pnpm -r --parallel dev",
    "test": "pnpm -r test",
    "lint": "pnpm -r lint"
  }
}
```

`pnpm-workspace.yaml`:
```yaml
packages:
  - packages/*
```

Root `tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "outDir": "dist"
  }
}
```

`.gitignore`:
```
node_modules/
dist/
.next/
.turbo/
*.tsbuildinfo
```

**Step 2: Create package directories and package.json files**

```bash
mkdir -p packages/shared packages/api packages/web packages/tui
```

`packages/shared/package.json`:
```json
{
  "name": "@frying-pan/shared",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "dist/index.js",
  "types": "dist/index.d.ts",
  "scripts": { "build": "tsc", "dev": "tsc --watch" },
  "devDependencies": { "typescript": "^5.7.0" }
}
```

`packages/api/package.json`:
```json
{
  "name": "@frying-pan/api",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "dist/index.js",
  "scripts": {
    "build": "tsc",
    "dev": "tsx watch src/index.ts",
    "start": "node dist/index.js",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "dependencies": {
    "@frying-pan/shared": "workspace:*",
    "fastify": "^5.0.0",
    "@fastify/websocket": "^11.0.0",
    "better-sqlite3": "^11.0.0"
  },
  "devDependencies": {
    "@types/better-sqlite3": "^7.6.0",
    "tsx": "^4.0.0",
    "typescript": "^5.7.0",
    "vitest": "^3.0.0"
  }
}
```

`packages/tui/package.json`:
```json
{
  "name": "@frying-pan/tui",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "bin": { "frying-pan": "dist/index.js" },
  "scripts": {
    "build": "tsc",
    "dev": "tsx watch src/index.tsx",
    "test": "vitest run"
  },
  "dependencies": {
    "@frying-pan/shared": "workspace:*",
    "ink": "^5.1.0",
    "react": "^18",
    "ws": "^8.0.0"
  },
  "devDependencies": {
    "@types/react": "^18",
    "@types/ws": "^8.0.0",
    "tsx": "^4.0.0",
    "typescript": "^5.7.0",
    "vitest": "^3.0.0"
  }
}
```

Each package gets a `tsconfig.json` extending root with `outDir: "dist"`, `rootDir: "src"`.

**Step 3: Create Next.js web package**

```bash
cd packages
pnpm create next-app web --typescript --tailwind --eslint --app --src-dir --no-import-alias
```

Then add `@frying-pan/shared` as workspace dependency and configure `next.config.js` with `transpilePackages: ["@frying-pan/shared"]`.

**Step 4: Install all dependencies**

```bash
cd /Users/mcbee/.openclaw/workspace/frying-pan
pnpm install
```

**Step 5: Commit**

```bash
git add -A && git commit -m "chore: scaffold frying-pan monorepo with 4 packages"
```

---

## Task 2: Shared Types Package

**Files:**
- Create: `packages/shared/src/index.ts`
- Create: `packages/shared/src/db-types.ts`
- Create: `packages/shared/src/api-types.ts`
- Create: `packages/shared/src/ws-types.ts`

**Step 1: Write DB row types** (`packages/shared/src/db-types.ts`)

Mirror the Eggs schema exactly:
- `RunRow` — id, workflow_id, task, status (running|completed|failed|cancelled), context (JSON string), repo_path, branch, created_at, updated_at
- `StepRow` — id, run_id, step_id, agent_id, depends_on (JSON|null), input_template, expects, status (waiting|pending|running|done|failed), type (single|loop), loop_config (JSON|null), output, retry_count, max_retries, abandoned_count, current_story_id, timestamps
- `StoryRow` — id, run_id, story_index, story_id, title, description, acceptance_criteria (JSON), status (pending|running|done|failed), output, retry_count, max_retries, timestamps
- `MedicCheckRow` — id, checked_at, issues_found, actions_taken, summary, details
- `HarnessGapRow` — id, issue_ref, description, created_at, resolved_at, sla_days

**Step 2: Write API response types** (`packages/shared/src/api-types.ts`)

- `RunListResponse` — { runs: RunRow[], total: number }
- `RunDetailResponse` — { run: RunRow, steps: StepRow[], stories: StoryRow[] }
- `RiskFile` — { path: string, riskTier: "high"|"medium"|"low" }
- `RiskResponse` — { files: RiskFile[], summary: { high, medium, low } }
- `MedicResponse`, `GapsResponse`, `StartRunRequest`, `StartRunResponse`, `ErrorResponse`

**Step 3: Write WebSocket event types** (`packages/shared/src/ws-types.ts`)

- `WsEventType` = "run:updated" | "step:updated" | "story:updated" | "medic:check" | "snapshot"
- `WsEvent` — { type, data }
- Specific event interfaces: `RunUpdatedEvent`, `StepUpdatedEvent`, `StoryUpdatedEvent`, `SnapshotEvent`

**Step 4: Barrel export** (`packages/shared/src/index.ts`)

```typescript
export * from "./db-types.js";
export * from "./api-types.js";
export * from "./ws-types.js";
```

**Step 5: Build and verify**

```bash
cd packages/shared && pnpm build
```
Expected: compiles, dist/ has .js + .d.ts files.

**Step 6: Commit**

```bash
git add packages/shared/ && git commit -m "feat(shared): DB row types, API types, WebSocket event types"
```

---

## Task 3: API Server — Database Layer (TDD)

**Files:**
- Create: `packages/api/src/db.ts`
- Create: `packages/api/src/db.test.ts`

**Step 1: Write the failing test** (`packages/api/src/db.test.ts`)

Create a test helper that creates a temp SQLite DB with the Eggs schema and seed data (2 runs, 1 step, 1 story). Write tests for:
- `getRuns()` returns all runs
- `getRuns({ status: "running" })` filters by status
- `getRun("run-1")` returns single run
- `getRun("nope")` returns undefined
- `getSteps("run-1")` returns steps for a run
- `getStories("run-1")` returns stories for a run
- `getMedicChecks()` returns medic history
- `getOpenGaps()` returns unresolved gaps
- `getSnapshot()` returns full state

**Step 2: Run test to verify it fails**

```bash
cd packages/api && pnpm test
```
Expected: FAIL — module not found.

**Step 3: Write minimal implementation** (`packages/api/src/db.ts`)

`EggsDb` class with `better-sqlite3` in readonly mode. Methods:
- `getRuns(opts?)` — SELECT with optional status filter, ORDER BY created_at DESC
- `getRun(id)` — SELECT WHERE id = ?
- `getSteps(runId)` — SELECT WHERE run_id = ? ORDER BY created_at
- `getStories(runId)` — SELECT WHERE run_id = ? ORDER BY story_index
- `getMedicChecks(limit)` — SELECT ORDER BY checked_at DESC LIMIT ?
- `getOpenGaps()` — SELECT WHERE resolved_at IS NULL
- `getSnapshot()` — all runs + all steps + all stories

**Step 4: Run tests, verify pass**

```bash
cd packages/api && pnpm test
```

**Step 5: Commit**

```bash
git add packages/api/src/db.ts packages/api/src/db.test.ts
git commit -m "feat(api): EggsDb read-only database layer with tests"
```

---

## Task 4: API Server — REST Routes (TDD)

**Files:**
- Create: `packages/api/src/routes.ts`
- Create: `packages/api/src/routes.test.ts`
- Create: `packages/api/src/index.ts`

**Step 1: Write the failing test** (`packages/api/src/routes.test.ts`)

Use Fastify's `app.inject()` for testing without starting a real server. Tests:
- `GET /runs` returns 200 with run list
- `GET /runs/:id` returns 200 with run detail (run + steps + stories)
- `GET /runs/:id` returns 404 for missing run
- `GET /medic` returns 200 with medic checks
- `GET /gaps` returns 200 with gaps

**Step 2: Run test, verify fails**

**Step 3: Write routes** (`packages/api/src/routes.ts`)

`registerRoutes(app, db)` function that registers:
- `GET /runs` — calls db.getRuns(), returns { runs, total }
- `GET /runs/:id` — calls db.getRun(), db.getSteps(), db.getStories()
- `GET /medic` — calls db.getMedicChecks()
- `GET /gaps` — calls db.getOpenGaps()
- `POST /runs` — calls `eggs run` via execFile (safe, no shell injection)
- `POST /runs/:id/cancel` — calls `eggs stop` via execFile

**Step 4: Write server entry** (`packages/api/src/index.ts`)

Fastify server on port 3001 (configurable via PORT env), reads EGGS_DB_PATH or defaults to `~/.eggs/eggs.db`.

**Step 5: Run tests, verify pass**

**Step 6: Commit**

```bash
git add packages/api/src/ && git commit -m "feat(api): REST routes — runs, medic, gaps, command center"
```

---

## Task 5: API Server — WebSocket Layer (TDD)

**Files:**
- Create: `packages/api/src/ws.ts`
- Create: `packages/api/src/ws.test.ts`

**Step 1: Write failing test** (`packages/api/src/ws.test.ts`)

Test `diffSnapshots()` function:
- Detects new run (not in previous snapshot)
- Detects run status change (updated_at differs)
- Returns empty for identical snapshots
- Detects step change
- Detects story change

**Step 2: Run test, verify fails**

**Step 3: Write implementation** (`packages/api/src/ws.ts`)

- `diffSnapshots(prev, curr)` — compares by updated_at per entity, returns WsEvent[]
- `setupWebSocket(app, db, intervalMs)` — registers @fastify/websocket, polls db.getSnapshot() every 1.5s, diffs, pushes events to connected clients. Sends initial snapshot on connect.

**Step 4: Wire into index.ts** — add `setupWebSocket(app, db)` after `registerRoutes`.

**Step 5: Run tests, verify pass**

**Step 6: Commit**

```bash
git add packages/api/src/ && git commit -m "feat(api): WebSocket with snapshot diffing for real-time updates"
```

---

## Task 6: Web Dashboard — Scaffold + Run List

**Files:**
- Modify: `packages/web/src/app/layout.tsx`
- Modify: `packages/web/src/app/page.tsx`
- Create: `packages/web/src/hooks/use-eggs.ts`
- Create: `packages/web/src/components/run-list.tsx`
- Create: `packages/web/src/components/status-badge.tsx`
- Create: `packages/web/src/components/nav.tsx`

**Step 1: WebSocket hook** (`use-eggs.ts`)

React hook connecting to `ws://localhost:3001/ws`. Receives snapshot on connect, applies diffs on subsequent events. Exposes `{ runs, steps, stories, connected }`.

**Step 2: StatusBadge component**

Color-coded badges: running (blue/pulse), completed (green), failed (red), cancelled (gray), waiting (gray outline), pending (yellow), done (green).

**Step 3: RunList component**

Table showing: short ID, workflow, task (truncated), status badge, step progress bar (done/total), created time.

**Step 4: Nav component**

Top nav: "Frying Pan" brand, links to Dashboard (/), Command Center (/command), Medic (/medic).

**Step 5: Layout + page**

Wire layout with nav, page with RunList.

**Step 6: Verify**

```bash
cd packages/api && pnpm dev &
cd packages/web && pnpm dev
```
Open localhost:3000, verify run list shows data from eggs.db.

**Step 7: Commit**

```bash
git add packages/web/ && git commit -m "feat(web): dashboard scaffold with live run list via WebSocket"
```

---

## Task 7: Web Dashboard — Run Detail + Drill-Down

**Files:**
- Create: `packages/web/src/app/runs/[id]/page.tsx`
- Create: `packages/web/src/components/pipeline-view.tsx`
- Create: `packages/web/src/components/step-panel.tsx`
- Create: `packages/web/src/components/story-list.tsx`
- Create: `packages/web/src/components/risk-panel.tsx`

**Step 1: PipelineView** — vertical step list with status indicators, agent names, retry counts. Loop steps show story progress.

**Step 2: StepPanel** — expandable panel: full output (monospace, scrollable), retry count, story list for loops.

**Step 3: StoryList** — table of stories with status badges, title, retry count.

**Step 4: RiskPanel** — fetches GET /runs/:id/risk, shows file list with risk tier color indicators + summary.

**Step 5: Run detail page** — composes PipelineView + StepPanel + RiskPanel.

**Step 6: Verify** — navigate to /runs/<id>, verify drill-down.

**Step 7: Commit**

```bash
git add packages/web/src/ && git commit -m "feat(web): run detail with pipeline view, step output, risk panel"
```

---

## Task 8: Web Dashboard — Command Center

**Files:**
- Create: `packages/web/src/app/command/page.tsx`
- Create: `packages/web/src/components/run-form.tsx`

**Step 1: RunForm** — workflow selector (hardcoded list: feature-dev, bug-fix, security-audit), task textarea, "Start Run" button. POSTs to /runs.

**Step 2: Command page** — renders form, shows success/error, links to new run.

**Step 3: Verify** — start a run from web UI.

**Step 4: Commit**

```bash
git add packages/web/src/ && git commit -m "feat(web): command center to start Eggs runs"
```

---

## Task 9: TUI — Live Dashboard

**Files:**
- Create: `packages/tui/src/index.tsx`
- Create: `packages/tui/src/components/run-list.tsx`
- Create: `packages/tui/src/components/status-badge.tsx`
- Create: `packages/tui/src/components/step-progress.tsx`
- Create: `packages/tui/src/hooks/use-ws.ts`

**Step 1: WebSocket hook** — same pattern as web, connects to ws://localhost:3001/ws.

**Step 2: RunList (Ink)** — compact table: ID, status, workflow, task, progress.

**Step 3: StepProgress** — for active run, shows step list with status + story progress.

**Step 4: Entry point** — parse CLI args (watch, runs, run <id>, start, medic), render Ink components.

**Step 5: Verify** — run `pnpm dev`, verify TUI shows data.

**Step 6: Commit**

```bash
git add packages/tui/ && git commit -m "feat(tui): live dashboard with run list and step progress"
```

---

## Task 10: TUI — Run Detail + Drill-Down

**Files:**
- Create: `packages/tui/src/components/run-detail.tsx`
- Create: `packages/tui/src/components/output-viewer.tsx`

**Step 1: RunDetail** — full step list with stories, keyboard nav (arrows, `o` for output, `q` to back).

**Step 2: OutputViewer** — scrollable monospace text display.

**Step 3: Wire** — `frying-pan run <id>` renders detail view.

**Step 4: Verify and commit**

```bash
git add packages/tui/ && git commit -m "feat(tui): run detail drill-down with output viewer"
```

---

## Task 11: Bacon Risk Integration

**Files:**
- Create: `packages/api/src/risk.ts`
- Create: `packages/api/src/risk.test.ts`
- Modify: `packages/api/src/routes.ts`

**Step 1: Write failing test** — test `getRiskForRun()` returns risk tiers for a file list.

**Step 2: Write implementation** (`packages/api/src/risk.ts`)

- Takes run's repo_path and branch
- Runs `git diff --name-only main...<branch>` via execFile (safe, no shell)
- Applies simplified risk tier logic (or shells out to `eggs tier`)
- Returns `{ files: [{ path, riskTier }], summary: { high, medium, low } }`

**Step 3: Wire** — add `GET /runs/:id/risk` route.

**Step 4: Run tests, commit**

```bash
git add packages/api/src/ && git commit -m "feat(api): Bacon risk integration — file-level risk tiers per run"
```

---

## Task 12: Final Integration + Polish

**Step 1: Add medic view** to both web (/medic page) and TUI (`frying-pan medic`).

**Step 2: End-to-end verification**

1. Start API: `cd packages/api && pnpm dev`
2. Start web: `cd packages/web && pnpm dev`
3. Open localhost:3000 — verify run list
4. Click a run — verify detail view
5. Go to Command Center — start a run
6. Terminal: `frying-pan` — verify TUI
7. `frying-pan run <id>` — verify drill-down
8. `frying-pan medic` — verify medic

**Step 3: Commit**

```bash
git add -A && git commit -m "feat: Frying Pan v1 complete"
```

---

## Task 13: Create GitHub Remote + Push

```bash
gh repo create zoidbergclawd/frying-pan --private --description "Eggs dashboard + TUI — the Breakfast Stack observability layer"
git remote add origin git@github.com:zoidbergclawd/frying-pan.git
git push -u origin main
```
