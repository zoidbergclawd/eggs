import type { EvidenceManifest, EggsContract } from "../types.js";

export interface EvidenceResult {
  valid: boolean;
  missingFlows: string[];
  staleFlows: string[];
  details: string[];
}

/**
 * Validate an evidence manifest against a contract and current SHA.
 * Checks SHA freshness, required flows, and pass status.
 */
export function validateEvidence(params: {
  manifest: EvidenceManifest;
  contract: EggsContract;
  currentSha: string;
}): EvidenceResult {
  const { manifest, contract, currentSha } = params;
  const missingFlows: string[] = [];
  const staleFlows: string[] = [];
  const details: string[] = [];

  const requiredFlows = contract.evidence?.browserFlows ?? [];

  if (manifest.sha !== currentSha) {
    for (const flow of requiredFlows) {
      staleFlows.push(flow);
    }
    details.push(
      `Evidence SHA ${manifest.sha} does not match current SHA ${currentSha} — all flows stale`
    );
    return { valid: false, missingFlows, staleFlows, details };
  }

  for (const flow of requiredFlows) {
    if (!manifest.flows[flow]) {
      missingFlows.push(flow);
      details.push(`Missing required flow: ${flow}`);
    } else if (manifest.flows[flow].status !== "pass") {
      missingFlows.push(flow);
      details.push(
        `Flow "${flow}" has status "${manifest.flows[flow].status}" (expected "pass")`
      );
    }
  }

  return {
    valid: missingFlows.length === 0 && staleFlows.length === 0,
    missingFlows,
    staleFlows,
    details,
  };
}
