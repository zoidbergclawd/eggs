import type { EggsContract, RiskTier } from "../types.js";

/**
 * Compute the risk tier for a set of changed files.
 * Checks tiers in order: high, medium, low. Highest match wins.
 */
export function computeRiskTier(
  changedFiles: string[],
  contract: EggsContract
): RiskTier {
  let highest: RiskTier = "low";

  for (const file of changedFiles) {
    const patterns = contract.riskTiers["high"];
    if (patterns) {
      for (const pattern of patterns) {
        if (matchesGlob(file, pattern)) return "high";
      }
    }

    const medPatterns = contract.riskTiers["medium"];
    if (medPatterns && highest === "low") {
      for (const pattern of medPatterns) {
        if (matchesGlob(file, pattern)) {
          highest = "medium";
          break;
        }
      }
    }
  }

  return highest;
}

/**
 * Simple glob matcher.
 * - ** matches any number of path segments
 * - * matches anything within a single segment (no /)
 * - . is a literal dot
 */
export function matchesGlob(filePath: string, pattern: string): boolean {
  let regexStr = "^";
  let i = 0;
  while (i < pattern.length) {
    if (pattern[i] === "*" && pattern[i + 1] === "*") {
      regexStr += ".*";
      i += 2;
      if (pattern[i] === "/") i++;
    } else if (pattern[i] === "*") {
      regexStr += "[^/]*";
      i++;
    } else if (pattern[i] === ".") {
      regexStr += "\\.";
      i++;
    } else if (pattern[i] === "?") {
      regexStr += "[^/]";
      i++;
    } else {
      regexStr += pattern[i];
      i++;
    }
  }
  regexStr += "$";
  return new RegExp(regexStr).test(filePath);
}
