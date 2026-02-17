// ── Template Engine Tests ────────────────────────────────────────────
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  resolveTemplate,
  parseOutputKeyValues,
  parseStoriesJson,
} from "./template.js";

// ── resolveTemplate ─────────────────────────────────────────────────

describe("resolveTemplate", () => {
  it("replaces a single variable", () => {
    const result = resolveTemplate("Hello {{name}}", { name: "Zoidberg" });
    assert.equal(result, "Hello Zoidberg");
  });

  it("replaces multiple variables", () => {
    const result = resolveTemplate("{{greeting}} {{name}}!", {
      greeting: "Hello",
      name: "World",
    });
    assert.equal(result, "Hello World!");
  });

  it("handles whitespace inside braces", () => {
    const result = resolveTemplate("Hi {{ name }}", { name: "Eggs" });
    assert.equal(result, "Hi Eggs");
  });

  it("resolves missing variable to [missing: key]", () => {
    const result = resolveTemplate("Hello {{name}}", {});
    assert.equal(result, "Hello [missing: name]");
  });

  it("handles mix of present and missing variables", () => {
    const result = resolveTemplate("{{greeting}} {{name}}", {
      greeting: "Hey",
    });
    assert.equal(result, "Hey [missing: name]");
  });

  it("passes through template with no variables", () => {
    const result = resolveTemplate("No variables here.", { foo: "bar" });
    assert.equal(result, "No variables here.");
  });

  it("returns empty string for empty template", () => {
    const result = resolveTemplate("", { foo: "bar" });
    assert.equal(result, "");
  });

  it("replaces repeated variable in multiple positions", () => {
    const result = resolveTemplate("{{x}} and {{x}} again", { x: "ok" });
    assert.equal(result, "ok and ok again");
  });
});

// ── parseOutputKeyValues ────────────────────────────────────────────

describe("parseOutputKeyValues", () => {
  it("parses a single KEY: value", () => {
    const result = parseOutputKeyValues("STATUS: ok");
    assert.deepEqual(result, { STATUS: "ok" });
  });

  it("parses multiple keys", () => {
    const result = parseOutputKeyValues("STATUS: ok\nPLAN: do things");
    assert.deepEqual(result, { STATUS: "ok", PLAN: "do things" });
  });

  it("appends continuation lines to the current key", () => {
    const result = parseOutputKeyValues("PLAN: step one\nstep two\nstep three");
    assert.deepEqual(result, { PLAN: "step one\nstep two\nstep three" });
  });

  it("ignores lines before the first key", () => {
    const result = parseOutputKeyValues(
      "some preamble\nmore preamble\nSTATUS: done"
    );
    assert.deepEqual(result, { STATUS: "done" });
  });

  it("handles a key with an empty value", () => {
    const result = parseOutputKeyValues("STATUS:");
    assert.deepEqual(result, { STATUS: "" });
  });

  it("handles keys with underscores", () => {
    const result = parseOutputKeyValues("SOME_KEY: value");
    assert.deepEqual(result, { SOME_KEY: "value" });
  });

  it("handles keys with numbers", () => {
    const result = parseOutputKeyValues("V2_PLAN: migrate");
    assert.deepEqual(result, { V2_PLAN: "migrate" });
  });

  it("trims trailing whitespace from values", () => {
    const result = parseOutputKeyValues("STATUS: ok   ");
    assert.deepEqual(result, { STATUS: "ok" });
  });

  it("returns empty object for empty input", () => {
    const result = parseOutputKeyValues("");
    assert.deepEqual(result, {});
  });

  it("handles multi-line continuation across multiple keys", () => {
    const input = [
      "PLAN: first line",
      "  continued indented",
      "STATUS: all good",
      "extra detail here",
    ].join("\n");
    const result = parseOutputKeyValues(input);
    assert.deepEqual(result, {
      PLAN: "first line\n  continued indented",
      STATUS: "all good\nextra detail here",
    });
  });
});

// ── parseStoriesJson ────────────────────────────────────────────────

const validStory = {
  storyId: "STORY-1",
  title: "Test story",
  description: "A story for testing",
  acceptanceCriteria: ["it works"],
};

describe("parseStoriesJson", () => {
  it("parses a valid single story", () => {
    const output = `STORIES_JSON:\n${JSON.stringify([validStory])}`;
    const result = parseStoriesJson(output);
    assert.deepEqual(result, [validStory]);
  });

  it("parses valid multiple stories", () => {
    const second = {
      storyId: "STORY-2",
      title: "Second story",
      description: "Another one",
      acceptanceCriteria: ["AC-1", "AC-2"],
    };
    const output = `STORIES_JSON:\n${JSON.stringify([validStory, second])}`;
    const result = parseStoriesJson(output);
    assert.equal(result.length, 2);
    assert.deepEqual(result[0], validStory);
    assert.deepEqual(result[1], second);
  });

  it("extracts stories when followed by another KEY", () => {
    const output = [
      "STORIES_JSON:",
      JSON.stringify([validStory]),
      "STATUS: done",
    ].join("\n");
    const result = parseStoriesJson(output);
    assert.deepEqual(result, [validStory]);
  });

  it("throws when STORIES_JSON marker is missing", () => {
    assert.throws(
      () => parseStoriesJson("STATUS: ok\nPLAN: none"),
      { message: "STORIES_JSON marker not found in output" }
    );
  });

  it("throws on invalid JSON", () => {
    const output = "STORIES_JSON:\n{not valid json[";
    assert.throws(
      () => parseStoriesJson(output),
      (err: Error) => {
        assert.match(err.message, /Invalid JSON in STORIES_JSON block/);
        return true;
      }
    );
  });

  it("throws when JSON is not an array", () => {
    const output = `STORIES_JSON:\n${JSON.stringify({ not: "an array" })}`;
    assert.throws(
      () => parseStoriesJson(output),
      { message: "STORIES_JSON must be a JSON array" }
    );
  });

  it("throws when storyId is missing", () => {
    const bad = { title: "T", description: "D", acceptanceCriteria: ["AC"] };
    const output = `STORIES_JSON:\n${JSON.stringify([bad])}`;
    assert.throws(
      () => parseStoriesJson(output),
      (err: Error) => {
        assert.match(err.message, /Story at index 0 missing required fields.*storyId/);
        return true;
      }
    );
  });

  it("throws when title is missing", () => {
    const bad = { storyId: "S-1", description: "D", acceptanceCriteria: ["AC"] };
    const output = `STORIES_JSON:\n${JSON.stringify([bad])}`;
    assert.throws(
      () => parseStoriesJson(output),
      (err: Error) => {
        assert.match(err.message, /Story at index 0 missing required fields.*title/);
        return true;
      }
    );
  });

  it("throws when description is missing", () => {
    const bad = { storyId: "S-1", title: "T", acceptanceCriteria: ["AC"] };
    const output = `STORIES_JSON:\n${JSON.stringify([bad])}`;
    assert.throws(
      () => parseStoriesJson(output),
      (err: Error) => {
        assert.match(err.message, /Story at index 0 missing required fields.*description/);
        return true;
      }
    );
  });

  it("throws when acceptanceCriteria is missing", () => {
    const bad = { storyId: "S-1", title: "T", description: "D" };
    const output = `STORIES_JSON:\n${JSON.stringify([bad])}`;
    assert.throws(
      () => parseStoriesJson(output),
      (err: Error) => {
        assert.match(err.message, /Story at index 0 missing required fields.*acceptanceCriteria/);
        return true;
      }
    );
  });

  it("throws when acceptanceCriteria is not an array", () => {
    const bad = {
      storyId: "S-1",
      title: "T",
      description: "D",
      acceptanceCriteria: "not an array",
    };
    const output = `STORIES_JSON:\n${JSON.stringify([bad])}`;
    assert.throws(
      () => parseStoriesJson(output),
      (err: Error) => {
        assert.match(err.message, /Story at index 0 missing required fields.*acceptanceCriteria/);
        return true;
      }
    );
  });
});
