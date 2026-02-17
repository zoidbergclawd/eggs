import type { EggsContract, RiskTier, EvidenceManifest } from "../types.js";
import { computeRiskTier } from "./risk-tier.js";

export interface GateResult {
  passed: boolean;
  tier: RiskTier;
  requiredChecks: string[];
  missingChecks: string[];
  details: string[];
}

/**
 * Run the preflight gate against changed files.
 * Computes risk tier, checks required checks, validates evidence SHA.
 */
export function runPreflightGate(params: {
  changedFiles: string[];
  contract: EggsContract;
  currentSha: string;
  completedChecks: string[];
  evidence?: EvidenceManifest;
  hasHumanReview?: boolean;
}): GateResult {
  const {
    changedFiles,
    contract,
    currentSha,
    completedChecks,
    evidence,
    hasHumanReview,
  } = params;

  const tier = computeRiskTier(changedFiles, contract);
  const policy = contract.mergePolicy[tier];
  const requiredChecks = policy?.requiredChecks ?? [];
  const details: string[] = [];
  const missingChecks: string[] = [];

  const completedSet = new Set(completedChecks);

  for (const check of requiredChecks) {
    if (check === "browser-evidence") {
      if (!evidence) {
        missingChecks.push(check);
        details.push("Missing browser evidence manifest");
      } else if (evidence.sha !== currentSha) {
        missingChecks.push(check);
        details.push(
          `Evidence SHA ${evidence.sha} does not match current SHA ${currentSha}`
        );
      }
    } else if (!completedSet.has(check)) {
      missingChecks.push(check);
      details.push(`Missing required check: ${check}`);
    }
  }

  if (policy?.requireHumanReview && !hasHumanReview) {
    missingChecks.push("human-review");
    details.push("Human review required for this risk tier");
  }

  return {
    passed: missingChecks.length === 0,
    tier,
    requiredChecks,
    missingChecks,
    details,
  };
}
