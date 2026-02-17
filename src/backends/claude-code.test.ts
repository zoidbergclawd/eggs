import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ClaudeCodeBackend } from "./claude-code.js";
import type { AgentBackend } from "../types.js";

describe("ClaudeCodeBackend", () => {
  it("implements AgentBackend interface", () => {
    const backend = new ClaudeCodeBackend();
    // Must have a spawn method matching AgentBackend
    assert.equal(typeof backend.spawn, "function");
  });

  it("accepts custom team name", () => {
    const backend = new ClaudeCodeBackend({ teamName: "my-team" });
    assert.equal(typeof backend.spawn, "function");
  });

  it("accepts custom working directory", () => {
    const backend = new ClaudeCodeBackend({ cwd: "/tmp" });
    assert.equal(typeof backend.spawn, "function");
  });

  it("satisfies AgentBackend contract shape", () => {
    const backend: AgentBackend = new ClaudeCodeBackend();
    // Verify the spawn method signature matches AgentBackend
    assert.equal(typeof backend.spawn, "function");
    assert.equal(backend.spawn.length, 1); // takes 1 params object
  });
});
