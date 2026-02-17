import { ClaudeCodeController } from "claude-code-controller";
import type { AgentBackend } from "../types.js";

export interface ClaudeCodeBackendOptions {
  teamName?: string;
  cwd?: string;
}

/**
 * Agent backend that spawns Claude Code agents via claude-code-controller.
 *
 * Each spawn() call:
 * 1. Initializes a controller (if not already)
 * 2. Spawns a new agent with the given prompt
 * 3. Waits for the agent's response
 * 4. Returns the output
 */
export class ClaudeCodeBackend implements AgentBackend {
  private teamName: string;
  private cwd: string;
  private controller: ClaudeCodeController | null = null;
  private agentCounter = 0;

  constructor(opts?: ClaudeCodeBackendOptions) {
    this.teamName = opts?.teamName ?? "eggs";
    this.cwd = opts?.cwd ?? process.cwd();
  }

  private async getController(): Promise<ClaudeCodeController> {
    if (this.controller) return this.controller;

    this.controller = new ClaudeCodeController({
      teamName: this.teamName,
      cwd: this.cwd,
      logLevel: "warn",
    });

    // Auto-approve all permissions so agents don't hang
    this.controller.on("permission:request", (agentName, msg) => {
      this.controller!.sendPermissionResponse(agentName, msg.requestId, true);
    });

    // Auto-approve plans so agents don't wait for human approval
    this.controller.on("plan:approval_request", (agentName, msg) => {
      this.controller!.sendPlanApproval(agentName, msg.requestId, true);
    });

    await this.controller.init();
    return this.controller;
  }

  async spawn(params: {
    agentId: string;
    prompt: string;
    model?: string;
    timeoutSeconds?: number;
  }): Promise<{ output: string }> {
    const ctrl = await this.getController();
    const timeout = (params.timeoutSeconds ?? 300) * 1000;
    const agentName = `${params.agentId}-${++this.agentCounter}`;

    const agent = await ctrl.spawnAgent({
      name: agentName,
      model: params.model,
      cwd: this.cwd,
      prompt: params.prompt,
      permissionMode: "bypassPermissions",
    });

    try {
      // Wait for the agent to respond
      const response = await agent.receive({ timeout });
      return { output: response || "" };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("timeout") || msg.includes("Timeout")) {
        throw new Error(
          `Agent ${params.agentId} timed out after ${params.timeoutSeconds ?? 300}s`
        );
      }
      throw err;
    } finally {
      // Clean up the agent process
      try {
        if (agent.isRunning) await agent.kill();
      } catch {
        /* ignore cleanup errors */
      }
    }
  }

  /**
   * Shut down the controller and all agents.
   * Call this when the Eggs worker is shutting down.
   */
  async shutdown(): Promise<void> {
    if (this.controller) {
      await this.controller.shutdown();
      this.controller = null;
    }
  }
}
