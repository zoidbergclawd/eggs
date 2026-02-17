import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractAgentOutput } from "./openclaw.js";

describe("extractAgentOutput", () => {
  it("extracts reply from result.reply JSON", () => {
    const raw = JSON.stringify({
      result: { reply: "STORIES_JSON: [{\"storyId\": \"s1\", \"title\": \"Story\"}]" },
    });
    assert.equal(
      extractAgentOutput(raw),
      'STORIES_JSON: [{"storyId": "s1", "title": "Story"}]'
    );
  });

  it("extracts reply from top-level reply JSON", () => {
    const raw = JSON.stringify({ reply: "STATUS: done\nCHANGES: fixed auth" });
    assert.equal(extractAgentOutput(raw), "STATUS: done\nCHANGES: fixed auth");
  });

  it("extracts output from result.output JSON", () => {
    const raw = JSON.stringify({ result: { output: "agent work product" } });
    assert.equal(extractAgentOutput(raw), "agent work product");
  });

  it("extracts output from top-level output JSON", () => {
    const raw = JSON.stringify({ output: "agent work product" });
    assert.equal(extractAgentOutput(raw), "agent work product");
  });

  it("strips session listing noise from non-JSON output", () => {
    const raw = [
      "Session store: /Users/mcbee/.openclaw/agents/main/sessions/sessions.json",
      "Sessions listed: 62",
      "Kind   Key                        Age       Model",
      "direct agent:main:main:...404079  5m ago    gemini-3-pro",
      "STORIES_JSON: [{\"storyId\": \"s1\"}]",
    ].join("\n");
    assert.equal(
      extractAgentOutput(raw),
      'direct agent:main:main:...404079  5m ago    gemini-3-pro\nSTORIES_JSON: [{"storyId": "s1"}]'
    );
  });

  it("returns raw text when no noise to strip", () => {
    assert.equal(
      extractAgentOutput("STATUS: done\nPLAN: implemented"),
      "STATUS: done\nPLAN: implemented"
    );
  });

  it("handles empty string", () => {
    assert.equal(extractAgentOutput(""), "");
  });

  it("handles whitespace-only string", () => {
    assert.equal(extractAgentOutput("   \n  "), "");
  });

  it("prefers result.reply over result.output", () => {
    const raw = JSON.stringify({
      result: { reply: "the reply", output: "the output" },
    });
    assert.equal(extractAgentOutput(raw), "the reply");
  });
});
