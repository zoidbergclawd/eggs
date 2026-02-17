// ── Agent Roles ─────────────────────────────────────────────────────
// Controls tool access. Verifier cannot write — structural guarantee.

export type AgentRole =
  | "analysis"
  | "coding"
  | "verification"
  | "testing"
  | "pr"
  | "scanning";

// ── Workflow Spec (parsed from YAML) ────────────────────────────────

export interface WorkflowAgentFiles {
  baseDir: string;
  files: Record<string, string>;
  skills?: string[];
}

export interface WorkflowAgent {
  id: string;
  name?: string;
  description?: string;
  role?: AgentRole;
  model?: string;
  pollingModel?: string;
  timeoutSeconds?: number;
  workspace: WorkflowAgentFiles;
}

export interface LoopConfig {
  over: "stories";
  completion: "all_done";
  freshSession?: boolean;
  verifyEach?: boolean;
  verifyStep?: string;
}

export interface WorkflowStepFailure {
  retryStep?: string;
  maxRetries?: number;
  onExhausted?: { escalateTo: string };
  escalateTo?: string;
}

export interface WorkflowStep {
  id: string;
  agent: string;
  type?: "single" | "loop";
  loop?: LoopConfig;
  dependsOn?: string[];
  verifyEach?: string;
  input: string;
  expects: string;
  maxRetries?: number;
  onFail?: WorkflowStepFailure;
}

export interface PollingConfig {
  model?: string;
  timeoutSeconds?: number;
}

export interface WorkflowSpec {
  id: string;
  name?: string;
  version?: number;
  polling?: PollingConfig;
  agents: WorkflowAgent[];
  steps: WorkflowStep[];
  context?: Record<string, string>;
}

// ── Runtime State ───────────────────────────────────────────────────

export interface Story {
  id: string;
  runId: string;
  storyIndex: number;
  storyId: string;
  title: string;
  description: string;
  acceptanceCriteria: string[];
  status: "pending" | "running" | "done" | "failed";
  output?: string;
  retryCount: number;
  maxRetries: number;
}

export type RunStatus = "running" | "completed" | "failed" | "cancelled";

export type StepStatus =
  | "waiting"
  | "pending"
  | "running"
  | "done"
  | "failed";

export interface StepResult {
  stepId: string;
  agentId: string;
  output: string;
  status: "done" | "retry" | "blocked";
  completedAt: string;
}

// ── Agent Backend ───────────────────────────────────────────────────
// Pluggable interface — not coupled to OpenClaw or any specific provider.

export interface AgentBackend {
  spawn(params: {
    agentId: string;
    prompt: string;
    model?: string;
    timeoutSeconds?: number;
  }): Promise<{ output: string }>;
}

// ── Enforcement ─────────────────────────────────────────────────────

export type RiskTier = "high" | "medium" | "low";

export interface MergePolicy {
  requiredChecks: string[];
  requireHumanReview?: boolean;
}

export interface EggsContract {
  version: string;
  riskTiers: Record<string, string[]>;
  mergePolicy: Record<string, MergePolicy>;
  evidence?: {
    browserFlows?: string[];
  };
}

export interface EvidenceFlow {
  status: "pass" | "fail";
  screenshot?: string;
  assertions: string[];
}

export interface EvidenceManifest {
  sha: string;
  timestamp: string;
  flows: Record<string, EvidenceFlow>;
}

// ── Medic ───────────────────────────────────────────────────────────

export type MedicSeverity = "critical" | "warning" | "info";
export type MedicAction =
  | "reset_step"
  | "fail_run"
  | "teardown_crons"
  | "none";

export interface MedicFinding {
  severity: MedicSeverity;
  message: string;
  action: MedicAction;
  runId?: string;
  stepId?: string;
  remediated?: boolean;
}

export interface MedicCheckResult {
  id: string;
  checkedAt: string;
  issuesFound: number;
  actionsTaken: number;
  summary: string;
  findings: MedicFinding[];
}
