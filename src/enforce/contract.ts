import fs from "node:fs";
import path from "node:path";
import type { EggsContract } from "../types.js";

/**
 * Load and parse eggs.json from the root of a repository.
 * Validates that the version field exists.
 */
export function loadContract(repoPath: string): EggsContract {
  const contractPath = path.join(repoPath, "eggs.json");

  if (!fs.existsSync(contractPath)) {
    throw new Error(`eggs.json not found at ${contractPath}`);
  }

  const raw = fs.readFileSync(contractPath, "utf-8");
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`eggs.json is not valid JSON: ${contractPath}`);
  }

  const contract = parsed as EggsContract;

  if (!contract.version) {
    throw new Error(`eggs.json missing required "version" field`);
  }

  return contract;
}

/**
 * Create a sensible default eggs.json contract.
 */
export function createDefaultContract(): EggsContract {
  return {
    version: "1",
    riskTiers: {
      high: ["src/api/**", "src/auth/**", "db/schema.*"],
      medium: ["src/components/**", "src/hooks/**"],
      low: ["**"],
    },
    mergePolicy: {
      high: {
        requiredChecks: [
          "preflight",
          "verify",
          "tests",
          "browser-evidence",
        ],
        requireHumanReview: true,
      },
      medium: {
        requiredChecks: ["preflight", "verify", "tests"],
      },
      low: {
        requiredChecks: ["preflight", "tests"],
      },
    },
  };
}

/**
 * Write an eggs.json contract to the root of a repository, pretty-printed.
 */
export function writeContract(
  repoPath: string,
  contract: EggsContract,
): void {
  const contractPath = path.join(repoPath, "eggs.json");
  fs.writeFileSync(contractPath, JSON.stringify(contract, null, 2) + "\n");
}
