import { execSync } from "node:child_process";
import type { AgentBackend } from "../types.js";

export class OpenClawBackend implements AgentBackend {
  async spawn(params: {
    agentId: string;
    prompt: string;
    model?: string;
    timeoutSeconds?: number;
  }): Promise<{ output: string }> {
    const args: string[] = ["sessions", "spawn"];
    args.push("--agent-id", params.agentId);
    args.push("--prompt", params.prompt);
    if (params.model) args.push("--model", params.model);

    const timeout = (params.timeoutSeconds ?? 300) * 1000;

    try {
      const cmd = "openclaw " + args.map((a) => JSON.stringify(a)).join(" ");
      const result = execSync(cmd, {
        timeout,
        encoding: "utf-8",
        maxBuffer: 10 * 1024 * 1024,
      });
      return { output: result.trim() };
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
