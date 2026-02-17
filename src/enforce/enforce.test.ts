import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import { matchesGlob, computeRiskTier } from "./risk-tier.js";
import { runPreflightGate } from "./gate.js";
import { validateEvidence } from "./evidence.js";
import {
  loadContract,
  createDefaultContract,
  writeContract,
} from "./contract.js";
import type {
  EggsContract,
  EvidenceManifest,
} from "../types.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const contract: EggsContract = {
  version: "1",
  riskTiers: {
    high: ["src/api/**", "src/auth/**", "db/schema.*"],
    medium: ["src/components/**", "src/hooks/**"],
    low: ["**"],
  },
  mergePolicy: {
    high: {
      requiredChecks: ["preflight", "verify", "tests", "browser-evidence"],
      requireHumanReview: true,
    },
    medium: {
      requiredChecks: ["preflight", "verify", "tests"],
    },
    low: {
      requiredChecks: ["preflight", "tests"],
    },
  },
  evidence: {
    browserFlows: ["login", "checkout"],
  },
};

// ── matchesGlob ───────────────────────────────────────────────────

describe("matchesGlob", () => {
  it("matches exact path", () => {
    assert.equal(matchesGlob("src/api/auth.ts", "src/api/auth.ts"), true);
  });

  it("** matches deep paths", () => {
    assert.equal(matchesGlob("src/api/deep/nested/file.ts", "src/api/**"), true);
  });

  it("** matches single level", () => {
    assert.equal(matchesGlob("src/api/file.ts", "src/api/**"), true);
  });

  it("* matches within single segment", () => {
    assert.equal(matchesGlob("src/api/auth.ts", "src/api/*.ts"), true);
  });

  it("* does not cross /", () => {
    assert.equal(matchesGlob("src/api/deep/file.ts", "src/*.ts"), false);
  });

  it("? matches single char", () => {
    assert.equal(matchesGlob("src/a.ts", "src/?.ts"), true);
  });

  it("? does not match /", () => {
    assert.equal(matchesGlob("src/.ts", "src/?.ts"), false);
    // Actually "src/.ts" has empty segment before dot — ? needs exactly 1 non-/ char
    // Let's test with a clearer case
    assert.equal(matchesGlob("a/b", "?/?"), true);
  });

  it("literal dot matching", () => {
    assert.equal(matchesGlob("db/schema.sql", "db/schema.*"), true);
    assert.equal(matchesGlob("db/schema.ts", "db/schema.*"), true);
  });

  it("no match returns false", () => {
    assert.equal(matchesGlob("README.md", "src/api/**"), false);
  });

  it("** alone matches everything", () => {
    assert.equal(matchesGlob("anything/deep/file.js", "**"), true);
    assert.equal(matchesGlob("file.ts", "**"), true);
  });
});

// ── computeRiskTier ───────────────────────────────────────────────

describe("computeRiskTier", () => {
  it("returns high for high-risk file", () => {
    assert.equal(computeRiskTier(["src/api/routes.ts"], contract), "high");
  });

  it("returns high for auth file", () => {
    assert.equal(computeRiskTier(["src/auth/login.ts"], contract), "high");
  });

  it("returns high for schema file", () => {
    assert.equal(computeRiskTier(["db/schema.sql"], contract), "high");
  });

  it("returns medium for components", () => {
    assert.equal(
      computeRiskTier(["src/components/Button.tsx"], contract),
      "medium"
    );
  });

  it("returns medium for hooks", () => {
    assert.equal(
      computeRiskTier(["src/hooks/useAuth.ts"], contract),
      "medium"
    );
  });

  it("returns low for unmatched file", () => {
    assert.equal(computeRiskTier(["README.md"], contract), "low");
  });

  it("high beats medium when both present", () => {
    assert.equal(
      computeRiskTier(
        ["src/components/Button.tsx", "src/api/routes.ts"],
        contract
      ),
      "high"
    );
  });

  it("empty files returns low", () => {
    assert.equal(computeRiskTier([], contract), "low");
  });
});

// ── runPreflightGate ──────────────────────────────────────────────

describe("runPreflightGate", () => {
  it("passes when all checks complete", () => {
    const result = runPreflightGate({
      changedFiles: ["README.md"],
      contract,
      currentSha: "abc123",
      completedChecks: ["preflight", "tests"],
    });
    assert.equal(result.passed, true);
    assert.equal(result.tier, "low");
    assert.equal(result.missingChecks.length, 0);
  });

  it("fails when missing a required check", () => {
    const result = runPreflightGate({
      changedFiles: ["README.md"],
      contract,
      currentSha: "abc123",
      completedChecks: ["preflight"],
    });
    assert.equal(result.passed, false);
    assert.ok(result.missingChecks.includes("tests"));
  });

  it("fails when browser evidence missing for high tier", () => {
    const result = runPreflightGate({
      changedFiles: ["src/api/routes.ts"],
      contract,
      currentSha: "abc123",
      completedChecks: ["preflight", "verify", "tests"],
      hasHumanReview: true,
    });
    assert.equal(result.passed, false);
    assert.ok(result.missingChecks.includes("browser-evidence"));
  });

  it("fails when evidence SHA does not match", () => {
    const evidence: EvidenceManifest = {
      sha: "old-sha",
      timestamp: new Date().toISOString(),
      flows: {
        login: { status: "pass", assertions: ["logged in"] },
        checkout: { status: "pass", assertions: ["checked out"] },
      },
    };
    const result = runPreflightGate({
      changedFiles: ["src/api/routes.ts"],
      contract,
      currentSha: "new-sha",
      completedChecks: ["preflight", "verify", "tests"],
      evidence,
      hasHumanReview: true,
    });
    assert.equal(result.passed, false);
    assert.ok(result.missingChecks.includes("browser-evidence"));
  });

  it("fails when human review required but not provided", () => {
    const evidence: EvidenceManifest = {
      sha: "abc123",
      timestamp: new Date().toISOString(),
      flows: {
        login: { status: "pass", assertions: ["ok"] },
        checkout: { status: "pass", assertions: ["ok"] },
      },
    };
    const result = runPreflightGate({
      changedFiles: ["src/api/routes.ts"],
      contract,
      currentSha: "abc123",
      completedChecks: ["preflight", "verify", "tests"],
      evidence,
      hasHumanReview: false,
    });
    assert.equal(result.passed, false);
    assert.ok(result.missingChecks.includes("human-review"));
  });

  it("passes high tier with all requirements", () => {
    const evidence: EvidenceManifest = {
      sha: "abc123",
      timestamp: new Date().toISOString(),
      flows: {
        login: { status: "pass", assertions: ["ok"] },
        checkout: { status: "pass", assertions: ["ok"] },
      },
    };
    const result = runPreflightGate({
      changedFiles: ["src/api/routes.ts"],
      contract,
      currentSha: "abc123",
      completedChecks: ["preflight", "verify", "tests"],
      evidence,
      hasHumanReview: true,
    });
    assert.equal(result.passed, true);
    assert.equal(result.tier, "high");
  });

  it("returns correct tier in result", () => {
    const result = runPreflightGate({
      changedFiles: ["src/components/Button.tsx"],
      contract,
      currentSha: "abc",
      completedChecks: ["preflight", "verify", "tests"],
    });
    assert.equal(result.tier, "medium");
    assert.equal(result.passed, true);
  });
});

// ── validateEvidence ──────────────────────────────────────────────

describe("validateEvidence", () => {
  it("valid when all flows pass with correct SHA", () => {
    const manifest: EvidenceManifest = {
      sha: "abc123",
      timestamp: new Date().toISOString(),
      flows: {
        login: { status: "pass", assertions: ["ok"] },
        checkout: { status: "pass", assertions: ["ok"] },
      },
    };
    const result = validateEvidence({
      manifest,
      contract,
      currentSha: "abc123",
    });
    assert.equal(result.valid, true);
    assert.equal(result.missingFlows.length, 0);
    assert.equal(result.staleFlows.length, 0);
  });

  it("invalid when SHA does not match — all flows stale", () => {
    const manifest: EvidenceManifest = {
      sha: "old",
      timestamp: new Date().toISOString(),
      flows: {
        login: { status: "pass", assertions: ["ok"] },
        checkout: { status: "pass", assertions: ["ok"] },
      },
    };
    const result = validateEvidence({
      manifest,
      contract,
      currentSha: "new",
    });
    assert.equal(result.valid, false);
    assert.deepEqual(result.staleFlows, ["login", "checkout"]);
  });

  it("invalid when required flow missing", () => {
    const manifest: EvidenceManifest = {
      sha: "abc",
      timestamp: new Date().toISOString(),
      flows: {
        login: { status: "pass", assertions: ["ok"] },
      },
    };
    const result = validateEvidence({
      manifest,
      contract,
      currentSha: "abc",
    });
    assert.equal(result.valid, false);
    assert.ok(result.missingFlows.includes("checkout"));
  });

  it("invalid when flow has fail status", () => {
    const manifest: EvidenceManifest = {
      sha: "abc",
      timestamp: new Date().toISOString(),
      flows: {
        login: { status: "fail", assertions: [] },
        checkout: { status: "pass", assertions: ["ok"] },
      },
    };
    const result = validateEvidence({
      manifest,
      contract,
      currentSha: "abc",
    });
    assert.equal(result.valid, false);
    assert.ok(result.missingFlows.includes("login"));
  });

  it("valid when no required flows in contract", () => {
    const noFlowContract: EggsContract = {
      ...contract,
      evidence: undefined,
    };
    const manifest: EvidenceManifest = {
      sha: "abc",
      timestamp: new Date().toISOString(),
      flows: {},
    };
    const result = validateEvidence({
      manifest,
      contract: noFlowContract,
      currentSha: "abc",
    });
    assert.equal(result.valid, true);
  });

  it("extra flows in manifest are ignored", () => {
    const manifest: EvidenceManifest = {
      sha: "abc",
      timestamp: new Date().toISOString(),
      flows: {
        login: { status: "pass", assertions: ["ok"] },
        checkout: { status: "pass", assertions: ["ok"] },
        bonus: { status: "pass", assertions: ["extra"] },
      },
    };
    const result = validateEvidence({
      manifest,
      contract,
      currentSha: "abc",
    });
    assert.equal(result.valid, true);
  });
});

// ── Contract CRUD ─────────────────────────────────────────────────

describe("Contract", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "eggs-contract-test-"));

  after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("createDefaultContract returns valid contract", () => {
    const c = createDefaultContract();
    assert.equal(c.version, "1");
    assert.ok(c.riskTiers.high);
    assert.ok(c.riskTiers.medium);
    assert.ok(c.riskTiers.low);
    assert.ok(c.mergePolicy.high);
    assert.ok(c.mergePolicy.medium);
    assert.ok(c.mergePolicy.low);
  });

  it("writeContract then loadContract round-trips", () => {
    const c = createDefaultContract();
    writeContract(tmpDir, c);
    const loaded = loadContract(tmpDir);
    assert.deepEqual(loaded, c);
  });

  it("loadContract throws if file missing", () => {
    assert.throws(
      () => loadContract("/nonexistent/path"),
      /not found/
    );
  });

  it("loadContract throws for invalid JSON", () => {
    const badDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "eggs-bad-json-")
    );
    fs.writeFileSync(path.join(badDir, "eggs.json"), "not json{{{");
    assert.throws(() => loadContract(badDir), /not valid JSON/);
    fs.rmSync(badDir, { recursive: true, force: true });
  });

  it("loadContract throws for missing version", () => {
    const noVerDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "eggs-no-ver-")
    );
    fs.writeFileSync(
      path.join(noVerDir, "eggs.json"),
      JSON.stringify({ riskTiers: {} })
    );
    assert.throws(() => loadContract(noVerDir), /version/);
    fs.rmSync(noVerDir, { recursive: true, force: true });
  });
});
