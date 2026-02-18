# Toast + Bacon Expansion Design

**Date:** 2026-02-17
**Status:** Approved
**Author:** Zoidberg + Jon McBee

---

## Part 1: Toast — Conversational Intent-to-PRD Planner

### What It Is

Standalone TUI that takes half-formed ideas and, through conversation, produces Eggs-ready task specs. The missing piece that makes the Breakfast Stack fully autonomous — from napkin sketch to running pipeline.

"Talk to it like Claude Code."

### Architecture

```
User runs: toast
    ↓
Ink TUI renders conversation interface
    ↓
Claude Code Controller powers the brain
  - Can read files, explore codebase, use tools
  - System prompt tuned for PRD generation, not code writing
    ↓
Iterative conversation loop:
  User: "I want a thing that detects bus factors"
  Toast: explores repo, asks clarifying questions
  Toast: proposes structured spec with acceptance criteria
  User: "looks good" or "change X"
    ↓
On approval, Toast outputs:
  1. Structured PRD (markdown)
  2. Eggs task string
  3. Workflow selection (feature-dev, bug-fix, security-audit)
    ↓
Optional: toast --run auto-launches eggs run with the spec
```

### Tech Stack

- TypeScript, Ink 5 (TUI), React 18
- `claude-code-controller` for agent brain
- Own repo: `toast/`

### Key Files

```
toast/
├── package.json
├── tsconfig.json
├── src/
│   ├── index.tsx          # Entry point, Ink render
│   ├── app.tsx            # Main conversation loop component
│   ├── controller.ts      # Claude Code Controller setup
│   ├── output.ts          # Structured PRD/spec formatter
│   ├── components/
│   │   ├── chat.tsx       # Message display (user + assistant)
│   │   ├── input.tsx      # User input with history
│   │   ├── spec-preview.tsx  # Live PRD preview panel
│   │   └── header.tsx     # Toast branding + status
│   └── prompts/
│       └── system.md      # The system prompt (Toast's soul)
└── tests/
    ├── output.test.ts     # Spec formatting tests
    └── components/        # Ink component tests
```

### System Prompt Design

The system prompt is the soul of Toast. It must:

1. **Be conversational** — not a form to fill out, a dialogue to have
2. **Ask clarifying questions** — probe for constraints, edge cases, success criteria
3. **Explore the codebase** — use tools to understand the repo context
4. **Think in terms of Eggs workflows** — know what feature-dev, bug-fix, and security-audit expect
5. **Output structured specs** — when the user says "looks good", produce:
   - Problem statement
   - Acceptance criteria
   - Architectural constraints
   - Task string for Eggs
   - Workflow selection

### UX Flow

```
┌──────────────────────────────────────────┐
│ TOAST v0.1              PRD: not started │
├──────────────────────────────────────────┤
│                                          │
│  Toast: What are you building today?     │
│                                          │
│  You: I want to add dark mode to the     │
│       dashboard                          │
│                                          │
│  Toast: I see you have a Next.js app     │
│  in packages/web/ with Tailwind. A few   │
│  questions:                              │
│                                          │
│  1. Should this be a toggle or follow    │
│     system preference?                   │
│  2. Do you want to persist the choice    │
│     across sessions?                     │
│                                          │
│  You: Toggle, yes persist it             │
│                                          │
│  Toast: Got it. Here's what I'm          │
│  thinking:                               │
│                                          │
│  [PRD Preview]                           │
│  Task: "Add dark mode toggle..."         │
│  Workflow: feature-dev                   │
│  Ready to cook? (y/n/edit)               │
│                                          │
├──────────────────────────────────────────┤
│ > _                                      │
└──────────────────────────────────────────┘
```

### CLI Interface

```bash
toast                      # Start conversational mode
toast --repo /path/to/repo # Point at a specific repo
toast --run                # Auto-launch eggs run on approval
toast --output spec.md     # Save PRD to file instead of launching
```

---

## Part 2: Bacon Expansion — Code Quality Analyzers

### What It Is

Expanding Bacon (risk-radar) from external AI risk monitoring to also evaluate internal code health: test coverage, software quality, and security vulnerabilities.

### Architecture

Follows Bacon's existing pattern: ingestion → scoring → storage → UI.

Three new analyzer modules plug into the existing pipeline:

```
New Analyzers (lib/ingest/)
    ↓
Produce RiskEvent rows with new categories
    ↓
Same LLM scoring pipeline
    ↓
Same DB, same UI, same Frying Pan integration
```

### New Risk Categories

| Category | Source | What It Detects |
|----------|--------|----------------|
| `low_coverage` | coverage analyzer | Files/modules below coverage threshold |
| `code_quality` | quality analyzer | Lint errors, type issues, stale deps |
| `security_vuln` | security analyzer | npm audit findings, known CVEs |
| `dependency_risk` | security analyzer | Outdated/abandoned dependencies |

### Analyzer Details

#### 1. Coverage Analyzer (`lib/ingest/coverage.ts`)

```typescript
interface CoverageResult {
  repoPath: string;
  overallPct: number;
  files: Array<{
    path: string;
    linePct: number;
    branchPct: number;
    uncoveredLines: number[];
  }>;
}

async function analyzeCoverage(repoPath: string): Promise<RiskEvent[]>
```

- Runs `npx vitest run --coverage --reporter=json` (or detects jest/mocha)
- Reads coverage JSON report
- Produces risk events for:
  - Overall coverage below 70% (high risk)
  - Individual files below 50% (medium risk)
  - Critical files with 0% coverage (high risk)

#### 2. Quality Analyzer (`lib/ingest/quality.ts`)

```typescript
async function analyzeQuality(repoPath: string): Promise<RiskEvent[]>
```

- Runs `npx eslint --format json src/` (or detects biome)
- Checks `npm outdated --json` for stale dependencies
- Checks tsconfig.json for strict mode
- Produces risk events for:
  - High error count (>20 errors = high risk)
  - Stale major versions (high risk)
  - Non-strict TypeScript (medium risk)

#### 3. Security Analyzer (`lib/ingest/security.ts`)

```typescript
async function analyzeSecurity(repoPath: string): Promise<RiskEvent[]>
```

- Runs `npm audit --json`
- Maps npm severity to risk scores (critical=9, high=7, moderate=5, low=2)
- Checks for known problematic patterns (hardcoded secrets via regex)
- Produces risk events for each vulnerability found

### New CLI Commands

```bash
npm run analyze:coverage -- --repo /path/to/repo
npm run analyze:quality -- --repo /path/to/repo
npm run analyze:security -- --repo /path/to/repo
npm run analyze:all -- --repo /path/to/repo
```

### Schema Changes

Add to `VALID_CATEGORIES` in scorer.ts:
```typescript
const VALID_CATEGORIES = [
  "bio", "cyber", "persuasion", "model_autonomy",  // existing
  "low_coverage", "code_quality", "security_vuln", "dependency_risk"  // new
];
```

Add optional `repoPath` field to RiskEvent model:
```prisma
model RiskEvent {
  // ... existing fields
  repoPath String?  // NEW: which repo this finding came from
}
```

### Frying Pan Integration

The existing Bacon tab in Frying Pan already reads from `GET /risk`. The new analyzer events flow through the same pipeline — they'll show up automatically in the Frying Pan dashboard alongside external risk signals.

---

## Part 3: The Full Breakfast Stack

After this build, the complete flow:

```
toast → talk through idea → approve spec
    ↓
eggs run → 19 agents execute across 3 workflows
    ↓
frying-pan → watch agents work in real-time (web + TUI)
    ↓
bacon → monitors risk throughout (external signals + code quality)
```

| Layer | Tool | Role |
|-------|------|------|
| Intent | **Toast** | Conversational TUI → structured PRD → `eggs run` |
| Orchestration | **Eggs** | 19 agents, 3 workflows, drives code to completion |
| Risk | **Bacon** | External AI risk signals + internal code quality/coverage/security |
| Dashboard | **Frying Pan** | Web + TUI monitoring, command center, Bacon overlay |

### Success Criteria

**Toast:**
- User can have a natural conversation that produces a structured PRD
- Toast can explore the target codebase during planning
- Outputs are directly consumable by `eggs run`
- `toast --run` launches the pipeline end-to-end

**Bacon Expansion:**
- Coverage analyzer detects low-coverage files
- Quality analyzer detects lint issues, stale deps, non-strict TS
- Security analyzer detects npm audit findings
- All new events flow through existing scoring pipeline
- Frying Pan shows internal + external risk signals together

---

*I LOVE BREAKFAST*
