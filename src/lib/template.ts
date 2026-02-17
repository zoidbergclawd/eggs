// ── Template Engine ─────────────────────────────────────────────────
// Variable resolution and output parsing for the workflow engine.

/**
 * Replace {{key}} placeholders with values from context.
 * Handles whitespace inside braces: {{ key }} works too.
 * Missing vars resolve to [missing: key] — allows partial resolution.
 */
export function resolveTemplate(
  template: string,
  context: Record<string, string>
): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_match, key: string) => {
    if (key in context) return context[key];
    return `[missing: ${key}]`;
  });
}

/**
 * Parse KEY: value lines from agent output.
 *
 * Keys are uppercase words with underscores (e.g., PLAN, CHANGES, STATUS).
 * Lines that don't match the KEY: pattern are continuation of the previous key.
 * Returns a map of key -> trimmed value.
 */
export function parseOutputKeyValues(
  output: string
): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = output.split("\n");
  let currentKey: string | null = null;

  const keyPattern = /^([A-Z][A-Z0-9_]*):\s?(.*)/;

  for (const line of lines) {
    const match = line.match(keyPattern);
    if (match) {
      currentKey = match[1];
      result[currentKey] = match[2];
    } else if (currentKey !== null) {
      // Continuation line — append to current key
      result[currentKey] += "\n" + line;
    }
    // Lines before the first key are ignored
  }

  // Trim all values
  for (const key of Object.keys(result)) {
    result[key] = result[key].trim();
  }

  return result;
}

interface StoryEntry {
  storyId: string;
  title: string;
  description: string;
  acceptanceCriteria: string[];
}

/**
 * Extract and parse the STORIES_JSON block from planner output.
 *
 * Looks for content between the STORIES_JSON: marker and either
 * end of output or the next KEY: marker. Parses the content as
 * a JSON array and validates each story has required fields.
 *
 * Throws on invalid JSON or missing required fields.
 */
export function parseStoriesJson(output: string): StoryEntry[] {
  // Find the STORIES_JSON block
  const markerPattern = /^STORIES_JSON:\s?/m;
  const markerMatch = output.match(markerPattern);

  if (!markerMatch || markerMatch.index === undefined) {
    throw new Error("STORIES_JSON marker not found in output");
  }

  const startIndex = markerMatch.index + markerMatch[0].length;

  // Find the end — either the next KEY: marker or end of output
  const rest = output.slice(startIndex);
  const nextKeyMatch = rest.match(/^[A-Z][A-Z0-9_]*:\s/m);
  const jsonBlock = nextKeyMatch && nextKeyMatch.index !== undefined
    ? rest.slice(0, nextKeyMatch.index)
    : rest;

  const trimmed = jsonBlock.trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(
      `Invalid JSON in STORIES_JSON block: ${(err as Error).message}`
    );
  }

  if (!Array.isArray(parsed)) {
    throw new Error("STORIES_JSON must be a JSON array");
  }

  const stories: StoryEntry[] = [];
  for (let i = 0; i < parsed.length; i++) {
    const item = parsed[i];
    const missing: string[] = [];
    if (!item.storyId) missing.push("storyId");
    if (!item.title) missing.push("title");
    if (!item.description) missing.push("description");
    if (!Array.isArray(item.acceptanceCriteria))
      missing.push("acceptanceCriteria");

    if (missing.length > 0) {
      throw new Error(
        `Story at index ${i} missing required fields: ${missing.join(", ")}`
      );
    }

    stories.push({
      storyId: item.storyId,
      title: item.title,
      description: item.description,
      acceptanceCriteria: item.acceptanceCriteria,
    });
  }

  return stories;
}
