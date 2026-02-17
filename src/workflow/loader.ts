import fs from "node:fs";
import YAML from "yaml";
import type {
  WorkflowSpec,
  WorkflowAgent,
  WorkflowStep,
  WorkflowStepFailure,
  LoopConfig,
  PollingConfig,
  WorkflowAgentFiles,
} from "../types.js";

// ── Error ──────────────────────────────────────────────────────────

export class WorkflowValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowValidationError";
  }
}

// ── Public API ─────────────────────────────────────────────────────

/**
 * Read a YAML workflow file from disk, parse it, validate it,
 * and return a fully-typed WorkflowSpec.
 */
export function loadWorkflow(filePath: string): WorkflowSpec {
  const raw = fs.readFileSync(filePath, "utf-8");
  return parseWorkflow(raw);
}

/**
 * Parse a YAML string into a validated WorkflowSpec.
 * Useful for testing without touching the filesystem.
 */
export function parseWorkflow(yamlContent: string): WorkflowSpec {
  const raw = YAML.parse(yamlContent);
  if (!raw || typeof raw !== "object") {
    throw new WorkflowValidationError("Workflow YAML must be an object");
  }
  const spec = mapWorkflowSpec(raw);
  validate(spec);
  return spec;
}

// ── Snake-case to camelCase mapping ────────────────────────────────

function mapWorkflowSpec(raw: Record<string, unknown>): WorkflowSpec {
  requireField(raw, "id", "workflow");
  requireField(raw, "agents", "workflow");
  requireField(raw, "steps", "workflow");

  if (!Array.isArray(raw.agents)) {
    throw new WorkflowValidationError("workflow.agents must be an array");
  }
  if (!Array.isArray(raw.steps)) {
    throw new WorkflowValidationError("workflow.steps must be an array");
  }

  return {
    id: String(raw.id),
    name: raw.name != null ? String(raw.name) : undefined,
    version: raw.version != null ? Number(raw.version) : undefined,
    polling: raw.polling != null
      ? mapPollingConfig(raw.polling as Record<string, unknown>)
      : undefined,
    agents: (raw.agents as unknown[]).map((a, i) =>
      mapAgent(a as Record<string, unknown>, i)
    ),
    steps: (raw.steps as unknown[]).map((s, i) =>
      mapStep(s as Record<string, unknown>, i)
    ),
    context: raw.context != null
      ? (raw.context as Record<string, string>)
      : undefined,
  };
}

function mapPollingConfig(raw: Record<string, unknown>): PollingConfig {
  return {
    model: raw.model != null ? String(raw.model) : undefined,
    timeoutSeconds: raw.timeout_seconds != null
      ? Number(raw.timeout_seconds)
      : undefined,
  };
}

function mapAgent(raw: Record<string, unknown>, index: number): WorkflowAgent {
  requireField(raw, "id", `agents[${index}]`);
  requireField(raw, "workspace", `agents[${index}]`);

  const ws = raw.workspace as Record<string, unknown>;

  const workspace: WorkflowAgentFiles = {
    baseDir: ws.base_dir != null ? String(ws.base_dir) : "",
    files: (ws.files ?? {}) as Record<string, string>,
    skills: ws.skills != null ? (ws.skills as string[]) : undefined,
  };

  return {
    id: String(raw.id),
    name: raw.name != null ? String(raw.name) : undefined,
    description: raw.description != null ? String(raw.description) : undefined,
    role: raw.role != null ? (String(raw.role) as WorkflowAgent["role"]) : undefined,
    model: raw.model != null ? String(raw.model) : undefined,
    pollingModel: raw.polling_model != null ? String(raw.polling_model) : undefined,
    timeoutSeconds: raw.timeout_seconds != null
      ? Number(raw.timeout_seconds)
      : undefined,
    workspace,
  };
}

function mapStep(raw: Record<string, unknown>, index: number): WorkflowStep {
  requireField(raw, "id", `steps[${index}]`);
  requireField(raw, "agent", `steps[${index}]`);
  requireField(raw, "input", `steps[${index}]`);
  requireField(raw, "expects", `steps[${index}]`);

  return {
    id: String(raw.id),
    agent: String(raw.agent),
    type: raw.type != null ? (String(raw.type) as WorkflowStep["type"]) : undefined,
    loop: raw.loop != null
      ? mapLoopConfig(raw.loop as Record<string, unknown>)
      : undefined,
    dependsOn: raw.depends_on != null
      ? (raw.depends_on as string[])
      : undefined,
    verifyEach: raw.verify_each != null ? String(raw.verify_each) : undefined,
    input: String(raw.input),
    expects: String(raw.expects),
    maxRetries: raw.max_retries != null ? Number(raw.max_retries) : undefined,
    onFail: raw.on_fail != null
      ? mapOnFail(raw.on_fail as Record<string, unknown>)
      : undefined,
  };
}

function mapLoopConfig(raw: Record<string, unknown>): LoopConfig {
  return {
    over: String(raw.over) as LoopConfig["over"],
    completion: String(raw.completion) as LoopConfig["completion"],
    freshSession: raw.fresh_session != null
      ? Boolean(raw.fresh_session)
      : undefined,
    verifyEach: raw.verify_each != null ? Boolean(raw.verify_each) : undefined,
    verifyStep: raw.verify_step != null ? String(raw.verify_step) : undefined,
  };
}

function mapOnFail(raw: Record<string, unknown>): WorkflowStepFailure {
  return {
    retryStep: raw.retry_step != null ? String(raw.retry_step) : undefined,
    maxRetries: raw.max_retries != null ? Number(raw.max_retries) : undefined,
    onExhausted: raw.on_exhausted != null
      ? { escalateTo: String((raw.on_exhausted as Record<string, unknown>).escalate_to) }
      : undefined,
    escalateTo: raw.escalate_to != null ? String(raw.escalate_to) : undefined,
  };
}

// ── Validation ─────────────────────────────────────────────────────

function validate(spec: WorkflowSpec): void {
  validateAgentRefs(spec);
  validateDependsOnRefs(spec);
  validateVerifyEachRefs(spec);
  validateNoCycles(spec);
}

/**
 * Every step.agent must reference a declared agent id.
 */
function validateAgentRefs(spec: WorkflowSpec): void {
  const agentIds = new Set(spec.agents.map((a) => a.id));
  for (const step of spec.steps) {
    if (!agentIds.has(step.agent)) {
      throw new WorkflowValidationError(
        `Step "${step.id}" references unknown agent "${step.agent}"`
      );
    }
  }
}

/**
 * Every entry in step.dependsOn must reference an existing step id.
 */
function validateDependsOnRefs(spec: WorkflowSpec): void {
  const stepIds = new Set(spec.steps.map((s) => s.id));
  for (const step of spec.steps) {
    if (!step.dependsOn) continue;
    for (const dep of step.dependsOn) {
      if (!stepIds.has(dep)) {
        throw new WorkflowValidationError(
          `Step "${step.id}" depends on unknown step "${dep}"`
        );
      }
    }
  }
}

/**
 * Every step.verifyEach must reference an existing step id.
 */
function validateVerifyEachRefs(spec: WorkflowSpec): void {
  const stepIds = new Set(spec.steps.map((s) => s.id));
  for (const step of spec.steps) {
    if (!step.verifyEach) continue;
    if (!stepIds.has(step.verifyEach)) {
      throw new WorkflowValidationError(
        `Step "${step.id}" has verify_each referencing unknown step "${step.verifyEach}"`
      );
    }
  }
}

/**
 * Detect cycles in the dependency graph using iterative DFS.
 * Attempts a topological sort; if a back-edge is found, throws.
 */
function validateNoCycles(spec: WorkflowSpec): void {
  // Build adjacency list: step -> steps it depends on (edges point to deps)
  // We detect cycles by finding back-edges during DFS traversal.
  const WHITE = 0; // unvisited
  const GRAY = 1;  // in current DFS path
  const BLACK = 2; // fully processed

  const color = new Map<string, number>();
  const adj = new Map<string, string[]>();

  for (const step of spec.steps) {
    color.set(step.id, WHITE);
    adj.set(step.id, step.dependsOn ?? []);
  }

  for (const step of spec.steps) {
    if (color.get(step.id) !== WHITE) continue;

    // Iterative DFS using explicit stack
    // Stack entries: [nodeId, index into adjacency list]
    const stack: [string, number][] = [[step.id, 0]];
    color.set(step.id, GRAY);

    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const nodeId = top[0];
      const neighbors = adj.get(nodeId)!;

      if (top[1] >= neighbors.length) {
        // Done processing this node
        color.set(nodeId, BLACK);
        stack.pop();
        continue;
      }

      const neighbor = neighbors[top[1]];
      top[1]++;

      const neighborColor = color.get(neighbor);
      if (neighborColor === GRAY) {
        // Back-edge found — cycle
        // Build cycle path for error message
        const cyclePath = stack.map((entry) => entry[0]);
        cyclePath.push(neighbor);
        throw new WorkflowValidationError(
          `Dependency cycle detected: ${cyclePath.join(" -> ")}`
        );
      }
      if (neighborColor === WHITE) {
        color.set(neighbor, GRAY);
        stack.push([neighbor, 0]);
      }
    }
  }
}

// ── Helpers ────────────────────────────────────────────────────────

function requireField(
  obj: Record<string, unknown>,
  field: string,
  context: string
): void {
  if (obj[field] == null) {
    throw new WorkflowValidationError(
      `Missing required field "${field}" in ${context}`
    );
  }
}
