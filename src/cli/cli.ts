#!/usr/bin/env node

// Runtime check: node:sqlite requires Node.js >= 22
try {
  await import("node:sqlite");
} catch {
  console.error(
    `Error: node:sqlite is not available.\n\n` +
      `Eggs requires Node.js >= 22 with native SQLite support.\n` +
      `Check: node -e "require('node:sqlite')"\n`
  );
  process.exit(1);
}

function printUsage() {
  process.stdout.write(
    [
      "eggs — multi-agent orchestration + quality enforcement",
      "",
      "Usage:",
      "  eggs run <workflow> <task>         Start a workflow run",
      "  eggs status [<query>]              Check run status",
      "  eggs runs                          List all runs",
      "  eggs resume <run-id>               Resume a failed run",
      "  eggs stop <run-id>                 Cancel a running workflow",
      "",
      "  eggs step peek <agent-id>          Check for pending work",
      "  eggs step claim <agent-id>         Claim pending step",
      '  eggs step complete <step-id>       Complete step (pipe output via stdin)',
      '  eggs step fail <step-id> "<error>" Fail step with retry logic',
      "",
      "  eggs init                          Create eggs.json in current repo",
      "  eggs gate <pr-url>                 Run preflight gate against a PR",
      "  eggs evidence <pr-url>             Check evidence manifest status",
      "  eggs tier [<file>...]              Compute risk tier for files",
      "",
      "  eggs medic run                     Run health check now",
      "  eggs medic status                  Show health summary",
      "",
      "  eggs version                       Show installed version",
      "",
    ].join("\n") + "\n"
  );
}

async function main() {
  const args = process.argv.slice(2);
  const [group] = args;

  if (!group || group === "--help" || group === "-h") {
    printUsage();
    return;
  }

  if (group === "version" || group === "--version" || group === "-v") {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const { dirname, join } = await import("node:path");
    const __filename = fileURLToPath(import.meta.url);
    const __dirname = dirname(__filename);
    try {
      const pkg = JSON.parse(
        readFileSync(join(__dirname, "..", "..", "package.json"), "utf-8")
      );
      console.log(`eggs v${pkg.version ?? "unknown"}`);
    } catch {
      console.log("eggs v?");
    }
    return;
  }

  // TODO: Wire up commands in Task 11
  console.error(`Unknown command: ${group}`);
  printUsage();
  process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
