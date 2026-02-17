import { execFileSync } from "node:child_process";
import type { AgentBackend } from "../types.js";

/**
 * Extract the agent's reply from openclaw JSON output.
 *
 * `openclaw agent --json` returns a JSON object with the agent's response.
 * The reply text lives at `.result.reply` or `.reply`.
 * If parsing fails, return the raw output (graceful degradation).
 */
export function extractAgentOutput(raw: string): string {
  const trimmed = raw.trim();

  // Try to parse as JSON
  try {
    const parsed = JSON.parse(trimmed);

    // openclaw agent --json puts the reply at .result.reply or .reply
    if (typeof parsed.result?.reply === "string") return parsed.result.reply;
    if (typeof parsed.reply === "string") return parsed.reply;

    // Fallback: if there's an output field
    if (typeof parsed.result?.output === "string") return parsed.result.output;
    if (typeof parsed.output === "string") return parsed.output;
  } catch {
    // Not JSON — might be plain text output
  }

  // Graceful degradation: strip any leading session-listing noise
  const lines = trimmed.split("\n");
  const contentStart = lines.findIndex(
    (line) =>
      !line.startsWith("Session store:") &&
      !line.startsWith("Sessions listed:") &&
      !line.match(/^Kind\s+Key\s+/)
  );

  if (contentStart > 0) {
    return lines.slice(contentStart).join("\n").trim();
  }

  return trimmed;
}

export class OpenClawBackend implements AgentBackend {
  async spawn(params: {
    agentId: string;
    prompt: string;
    model?: string;
    timeoutSeconds?: number;
  }): Promise<{ output: string }> {
    const args: string[] = ["agent", "--local", "--json"];
    args.push("--agent", params.agentId);
    args.push("--message", params.prompt);
    if (params.model) args.push("--model", params.model);

    const timeout = (params.timeoutSeconds ?? 300) * 1000;

    try {
      const result = execFileSync("openclaw", args, {
        timeout,
        encoding: "utf-8",
        maxBuffer: 10 * 1024 * 1024,
      });
      return { output: extractAgentOutput(result) };
    } catch (err: unknown) {
      const e = err as NodeJS.ErrnoException;
      if (e.code === "ENOENT") {
        throw new Error(
          "openclaw CLI not found. Install it or use a different backend."
        );
      }
      throw err;
    }
  }
}
