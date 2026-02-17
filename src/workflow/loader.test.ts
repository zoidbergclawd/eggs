import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseWorkflow, WorkflowValidationError } from "./loader.js";

// ── Helpers ────────────────────────────────────────────────────────

/** Minimal valid workflow YAML that every positive test can extend. */
function minimalYaml(): string {
  return `
id: wf-minimal
agents:
  - id: agent-a
    workspace:
      base_dir: /tmp/a
      files: {}
steps:
  - id: step-a
    agent: agent-a
    input: "do something"
    expects: "something.txt"
`;
}

/** Assert that calling parseWorkflow with the given YAML throws a WorkflowValidationError
 *  whose message includes every substring in `fragments`. */
function assertValidationError(yaml: string, ...fragments: string[]): void {
  assert.throws(
    () => parseWorkflow(yaml),
    (err: unknown) => {
      assert.ok(err instanceof WorkflowValidationError, `Expected WorkflowValidationError but got ${err}`);
      for (const frag of fragments) {
        assert.ok(
          (err as WorkflowValidationError).message.includes(frag),
          `Expected message to include "${frag}", got: "${(err as WorkflowValidationError).message}"`,
        );
      }
      return true;
    },
  );
}

// ── Valid workflows ────────────────────────────────────────────────

describe("parseWorkflow — valid inputs", () => {
  it("parses a minimal valid workflow", () => {
    const spec = parseWorkflow(minimalYaml());
    assert.equal(spec.id, "wf-minimal");
    assert.equal(spec.agents.length, 1);
    assert.equal(spec.agents[0].id, "agent-a");
    assert.equal(spec.agents[0].workspace.baseDir, "/tmp/a");
    assert.equal(spec.steps.length, 1);
    assert.equal(spec.steps[0].id, "step-a");
    assert.equal(spec.steps[0].agent, "agent-a");
    assert.equal(spec.steps[0].input, "do something");
    assert.equal(spec.steps[0].expects, "something.txt");
  });

  it("parses a workflow with all optional fields", () => {
    const yaml = `
id: wf-full
name: Full Workflow
version: 2
polling:
  model: claude-opus-4-20250514
  timeout_seconds: 300
context:
  repo: my-repo
  branch: main
agents:
  - id: coder
    name: Coder Agent
    description: Writes code
    role: coding
    model: claude-opus-4-20250514
    polling_model: claude-sonnet-4-20250514
    timeout_seconds: 600
    workspace:
      base_dir: /tmp/coder
      files:
        "src/index.ts": "readonly"
      skills:
        - typescript
  - id: verifier
    name: Verifier Agent
    role: verification
    workspace:
      base_dir: /tmp/verifier
      files: {}
steps:
  - id: code
    agent: coder
    type: loop
    loop:
      over: stories
      completion: all_done
      fresh_session: true
      verify_each: true
      verify_step: verify
    input: "implement the story"
    expects: "*.ts files"
    max_retries: 3
    on_fail:
      retry_step: code
      max_retries: 2
      on_exhausted:
        escalate_to: verifier
  - id: verify
    agent: verifier
    depends_on:
      - code
    input: "verify the code"
    expects: "verification.md"
`;
    const spec = parseWorkflow(yaml);

    // Top-level optionals
    assert.equal(spec.name, "Full Workflow");
    assert.equal(spec.version, 2);
    assert.deepEqual(spec.context, { repo: "my-repo", branch: "main" });

    // Polling config (snake_case -> camelCase)
    assert.ok(spec.polling);
    assert.equal(spec.polling!.model, "claude-opus-4-20250514");
    assert.equal(spec.polling!.timeoutSeconds, 300);

    // Agent with all optional fields
    const coder = spec.agents[0];
    assert.equal(coder.name, "Coder Agent");
    assert.equal(coder.description, "Writes code");
    assert.equal(coder.role, "coding");
    assert.equal(coder.model, "claude-opus-4-20250514");
    assert.equal(coder.pollingModel, "claude-sonnet-4-20250514");
    assert.equal(coder.timeoutSeconds, 600);
    assert.deepEqual(coder.workspace.skills, ["typescript"]);
    assert.deepEqual(coder.workspace.files, { "src/index.ts": "readonly" });

    // Step with loop config
    const codeStep = spec.steps[0];
    assert.equal(codeStep.type, "loop");
    assert.ok(codeStep.loop);
    assert.equal(codeStep.loop!.over, "stories");
    assert.equal(codeStep.loop!.completion, "all_done");
    assert.equal(codeStep.loop!.freshSession, true);
    assert.equal(codeStep.loop!.verifyEach, true);
    assert.equal(codeStep.loop!.verifyStep, "verify");
    assert.equal(codeStep.maxRetries, 3);

    // on_fail mapping
    assert.ok(codeStep.onFail);
    assert.equal(codeStep.onFail!.retryStep, "code");
    assert.equal(codeStep.onFail!.maxRetries, 2);
    assert.ok(codeStep.onFail!.onExhausted);
    assert.equal(codeStep.onFail!.onExhausted!.escalateTo, "verifier");

    // depends_on -> dependsOn
    const verifyStep = spec.steps[1];
    assert.deepEqual(verifyStep.dependsOn, ["code"]);
  });

  it("parses a valid DAG with no cycles", () => {
    const yaml = `
id: wf-dag
agents:
  - id: a1
    workspace: { base_dir: /tmp/a1, files: {} }
steps:
  - id: s1
    agent: a1
    input: "start"
    expects: "s1.out"
  - id: s2
    agent: a1
    depends_on: [s1]
    input: "middle"
    expects: "s2.out"
  - id: s3
    agent: a1
    depends_on: [s2]
    input: "end"
    expects: "s3.out"
`;
    const spec = parseWorkflow(yaml);
    assert.equal(spec.steps.length, 3);
    assert.deepEqual(spec.steps[1].dependsOn, ["s1"]);
    assert.deepEqual(spec.steps[2].dependsOn, ["s2"]);
  });

  it("parses a diamond dependency (valid DAG)", () => {
    const yaml = `
id: wf-diamond
agents:
  - id: a1
    workspace: { base_dir: /tmp/a1, files: {} }
steps:
  - id: root
    agent: a1
    input: "root"
    expects: "root.out"
  - id: left
    agent: a1
    depends_on: [root]
    input: "left"
    expects: "left.out"
  - id: right
    agent: a1
    depends_on: [root]
    input: "right"
    expects: "right.out"
  - id: join
    agent: a1
    depends_on: [left, right]
    input: "join"
    expects: "join.out"
`;
    const spec = parseWorkflow(yaml);
    assert.equal(spec.steps.length, 4);
    assert.deepEqual(spec.steps[3].dependsOn, ["left", "right"]);
  });
});

// ── Missing required fields ────────────────────────────────────────

describe("parseWorkflow — missing required fields", () => {
  it("throws when id is missing from workflow", () => {
    const yaml = `
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
steps:
  - id: s
    agent: a
    input: x
    expects: y
`;
    assertValidationError(yaml, "id", "workflow");
  });

  it("throws when agents is missing from workflow", () => {
    const yaml = `
id: wf
steps:
  - id: s
    agent: a
    input: x
    expects: y
`;
    assertValidationError(yaml, "agents", "workflow");
  });

  it("throws when steps is missing from workflow", () => {
    const yaml = `
id: wf
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
`;
    assertValidationError(yaml, "steps", "workflow");
  });

  it("throws when agent id is missing", () => {
    const yaml = `
id: wf
agents:
  - workspace: { base_dir: /tmp, files: {} }
steps:
  - id: s
    agent: a
    input: x
    expects: y
`;
    assertValidationError(yaml, "id", "agents[0]");
  });

  it("throws when agent workspace is missing", () => {
    const yaml = `
id: wf
agents:
  - id: a
steps:
  - id: s
    agent: a
    input: x
    expects: y
`;
    assertValidationError(yaml, "workspace", "agents[0]");
  });

  it("throws when step id is missing", () => {
    const yaml = `
id: wf
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
steps:
  - agent: a
    input: x
    expects: y
`;
    assertValidationError(yaml, "id", "steps[0]");
  });

  it("throws when step agent is missing", () => {
    const yaml = `
id: wf
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
steps:
  - id: s
    input: x
    expects: y
`;
    assertValidationError(yaml, "agent", "steps[0]");
  });

  it("throws when step input is missing", () => {
    const yaml = `
id: wf
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
steps:
  - id: s
    agent: a
    expects: y
`;
    assertValidationError(yaml, "input", "steps[0]");
  });

  it("throws when step expects is missing", () => {
    const yaml = `
id: wf
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
steps:
  - id: s
    agent: a
    input: x
`;
    assertValidationError(yaml, "expects", "steps[0]");
  });
});

// ── Non-array agents / steps ───────────────────────────────────────

describe("parseWorkflow — non-array agents/steps", () => {
  it("throws when agents is not an array", () => {
    const yaml = `
id: wf
agents: "not-an-array"
steps:
  - id: s
    agent: a
    input: x
    expects: y
`;
    assertValidationError(yaml, "agents", "array");
  });

  it("throws when steps is not an array", () => {
    const yaml = `
id: wf
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
steps: "not-an-array"
`;
    assertValidationError(yaml, "steps", "array");
  });
});

// ── Reference validation ───────────────────────────────────────────

describe("parseWorkflow — reference validation", () => {
  it("throws on unknown agent ref in step", () => {
    const yaml = `
id: wf
agents:
  - id: real-agent
    workspace: { base_dir: /tmp, files: {} }
steps:
  - id: s1
    agent: ghost-agent
    input: x
    expects: y
`;
    assertValidationError(yaml, "ghost-agent", "unknown agent");
  });

  it("throws on unknown depends_on ref", () => {
    const yaml = `
id: wf
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
steps:
  - id: s1
    agent: a
    input: x
    expects: y
  - id: s2
    agent: a
    depends_on: [nonexistent]
    input: x
    expects: y
`;
    assertValidationError(yaml, "nonexistent", "unknown step");
  });

  it("throws on unknown verify_each ref", () => {
    const yaml = `
id: wf
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
steps:
  - id: s1
    agent: a
    verify_each: phantom-step
    input: x
    expects: y
`;
    assertValidationError(yaml, "phantom-step", "unknown step");
  });
});

// ── Cycle detection ────────────────────────────────────────────────

describe("parseWorkflow — cycle detection", () => {
  it("detects a simple cycle (A depends on B, B depends on A)", () => {
    const yaml = `
id: wf
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
steps:
  - id: alpha
    agent: a
    depends_on: [beta]
    input: x
    expects: y
  - id: beta
    agent: a
    depends_on: [alpha]
    input: x
    expects: y
`;
    assertValidationError(yaml, "cycle");
  });

  it("detects a complex cycle (A -> B -> C -> A)", () => {
    const yaml = `
id: wf
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
steps:
  - id: s1
    agent: a
    depends_on: [s3]
    input: x
    expects: y
  - id: s2
    agent: a
    depends_on: [s1]
    input: x
    expects: y
  - id: s3
    agent: a
    depends_on: [s2]
    input: x
    expects: y
`;
    assertValidationError(yaml, "cycle");
  });

  it("detects self-dependency", () => {
    const yaml = `
id: wf
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
steps:
  - id: s1
    agent: a
    depends_on: [s1]
    input: x
    expects: y
`;
    assertValidationError(yaml, "cycle");
  });
});

// ── Empty / null / invalid YAML ────────────────────────────────────

describe("parseWorkflow — empty and null input", () => {
  it("throws on empty string", () => {
    assert.throws(
      () => parseWorkflow(""),
      (err: unknown) => err instanceof WorkflowValidationError,
    );
  });

  it("throws on YAML null literal", () => {
    assert.throws(
      () => parseWorkflow("null"),
      (err: unknown) => err instanceof WorkflowValidationError,
    );
  });

  it("throws on YAML scalar", () => {
    assert.throws(
      () => parseWorkflow("just a string"),
      (err: unknown) => err instanceof WorkflowValidationError,
    );
  });

  it("throws on YAML array (not an object)", () => {
    assert.throws(
      () => parseWorkflow("- item1\n- item2"),
      (err: unknown) => err instanceof WorkflowValidationError,
    );
  });
});

// ── Snake_case -> camelCase mapping ────────────────────────────────

describe("parseWorkflow — camelCase mapping", () => {
  it("maps loop config snake_case fields to camelCase", () => {
    const yaml = `
id: wf
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
steps:
  - id: code
    agent: a
    type: loop
    loop:
      over: stories
      completion: all_done
      fresh_session: true
      verify_each: false
      verify_step: review
    input: "implement"
    expects: "*.ts"
  - id: review
    agent: a
    input: "review"
    expects: "review.md"
`;
    const spec = parseWorkflow(yaml);
    const loop = spec.steps[0].loop!;
    assert.equal(loop.freshSession, true);
    assert.equal(loop.verifyEach, false);
    assert.equal(loop.verifyStep, "review");
  });

  it("maps polling timeout_seconds to timeoutSeconds", () => {
    const yaml = `
id: wf
polling:
  model: fast-model
  timeout_seconds: 120
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
steps:
  - id: s
    agent: a
    input: x
    expects: y
`;
    const spec = parseWorkflow(yaml);
    assert.equal(spec.polling!.timeoutSeconds, 120);
    assert.equal(spec.polling!.model, "fast-model");
  });

  it("maps agent polling_model and timeout_seconds to camelCase", () => {
    const yaml = `
id: wf
agents:
  - id: a
    polling_model: poll-model
    timeout_seconds: 900
    workspace: { base_dir: /tmp, files: {} }
steps:
  - id: s
    agent: a
    input: x
    expects: y
`;
    const spec = parseWorkflow(yaml);
    assert.equal(spec.agents[0].pollingModel, "poll-model");
    assert.equal(spec.agents[0].timeoutSeconds, 900);
  });

  it("maps step depends_on to dependsOn", () => {
    const yaml = `
id: wf
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
steps:
  - id: s1
    agent: a
    input: x
    expects: y
  - id: s2
    agent: a
    depends_on: [s1]
    input: x
    expects: y
`;
    const spec = parseWorkflow(yaml);
    assert.deepEqual(spec.steps[1].dependsOn, ["s1"]);
  });

  it("maps step verify_each to verifyEach", () => {
    const yaml = `
id: wf
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
steps:
  - id: s1
    agent: a
    input: x
    expects: y
  - id: s2
    agent: a
    verify_each: s1
    input: x
    expects: y
`;
    const spec = parseWorkflow(yaml);
    assert.equal(spec.steps[1].verifyEach, "s1");
  });

  it("maps step max_retries to maxRetries", () => {
    const yaml = `
id: wf
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
steps:
  - id: s
    agent: a
    max_retries: 5
    input: x
    expects: y
`;
    const spec = parseWorkflow(yaml);
    assert.equal(spec.steps[0].maxRetries, 5);
  });

  it("maps on_fail with retry_step, max_retries, and on_exhausted.escalate_to", () => {
    const yaml = `
id: wf
agents:
  - id: coder
    workspace: { base_dir: /tmp/c, files: {} }
  - id: reviewer
    workspace: { base_dir: /tmp/r, files: {} }
steps:
  - id: code
    agent: coder
    input: write code
    expects: code.ts
    on_fail:
      retry_step: code
      max_retries: 3
      on_exhausted:
        escalate_to: reviewer
  - id: review
    agent: reviewer
    depends_on: [code]
    input: review it
    expects: review.md
`;
    const spec = parseWorkflow(yaml);
    const onFail = spec.steps[0].onFail!;
    assert.equal(onFail.retryStep, "code");
    assert.equal(onFail.maxRetries, 3);
    assert.ok(onFail.onExhausted);
    assert.equal(onFail.onExhausted!.escalateTo, "reviewer");
  });

  it("maps on_fail with escalate_to shorthand", () => {
    const yaml = `
id: wf
agents:
  - id: a
    workspace: { base_dir: /tmp, files: {} }
  - id: b
    workspace: { base_dir: /tmp/b, files: {} }
steps:
  - id: s
    agent: a
    input: x
    expects: y
    on_fail:
      escalate_to: b
`;
    const spec = parseWorkflow(yaml);
    assert.equal(spec.steps[0].onFail!.escalateTo, "b");
  });

  it("maps workspace base_dir to baseDir", () => {
    const yaml = `
id: wf
agents:
  - id: a
    workspace:
      base_dir: /home/user/project
      files:
        README.md: readonly
steps:
  - id: s
    agent: a
    input: x
    expects: y
`;
    const spec = parseWorkflow(yaml);
    assert.equal(spec.agents[0].workspace.baseDir, "/home/user/project");
    assert.deepEqual(spec.agents[0].workspace.files, { "README.md": "readonly" });
  });
});

// ── Error class ────────────────────────────────────────────────────

describe("WorkflowValidationError", () => {
  it("is an instance of Error", () => {
    const err = new WorkflowValidationError("test");
    assert.ok(err instanceof Error);
    assert.ok(err instanceof WorkflowValidationError);
  });

  it("has name WorkflowValidationError", () => {
    const err = new WorkflowValidationError("boom");
    assert.equal(err.name, "WorkflowValidationError");
    assert.equal(err.message, "boom");
  });
});
