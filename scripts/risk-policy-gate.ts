#!/usr/bin/env tsx
/**
 * Risk Policy Gate — Preflight check before expensive CI
 * 
 * Reads risk-policy.json, determines risk tier for changed files,
 * validates required checks, and gates CI fanout.
 */

import { execSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { minimatch } from "minimatch";

interface RiskTier {
  description: string;
  paths: string[];
  requiredChecks: string[];
  requireHumanApproval: boolean;
  maxRemediationAttempts: number;
}

interface RiskPolicy {
  riskTiers: Record<string, RiskTier>;
  defaultTier: string;
  docsDriftRules: {
    triggers: Record<string, string[]>;
  };
  evidenceRequirements: {
    browserEvidence: {
      requiredFor: string[];
      manifestPath: string;
      maxAgeMinutes: number;
    };
  };
}

// --- Load policy ---
const policyPath = path.resolve(__dirname, "../risk-policy.json");
const policy: RiskPolicy = JSON.parse(fs.readFileSync(policyPath, "utf-8"));

// --- Get changed files ---
function getChangedFiles(): string[] {
  const base = process.env.GITHUB_BASE_REF || "main";
  const head = process.env.GITHUB_HEAD_REF || "HEAD";

  try {
    // In CI: compare PR base to head
    const diff = execSync(`git diff --name-only origin/${base}...${head}`, {
      encoding: "utf-8",
    });
    return diff.trim().split("\n").filter(Boolean);
  } catch {
    // Local: compare to main
    const diff = execSync(`git diff --name-only main...HEAD`, {
      encoding: "utf-8",
    });
    return diff.trim().split("\n").filter(Boolean);
  }
}

// --- Determine risk tier for a file ---
function getFileTier(file: string): string {
  const tiers = Object.entries(policy.riskTiers);
  // Check from highest to lowest priority
  const tierOrder = ["critical", "high", "medium", "low"];

  for (const tierName of tierOrder) {
    const tier = policy.riskTiers[tierName];
    if (!tier) continue;
    for (const pattern of tier.paths) {
      if (minimatch(file, pattern)) {
        return tierName;
      }
    }
  }
  return policy.defaultTier;
}

// --- Compute highest risk tier across all changed files ---
function computeHighestTier(files: string[]): { tier: string; files: Record<string, string> } {
  const tierPriority: Record<string, number> = {
    critical: 4,
    high: 3,
    medium: 2,
    low: 1,
  };

  let highest = "low";
  const fileMap: Record<string, string> = {};

  for (const file of files) {
    const tier = getFileTier(file);
    fileMap[file] = tier;
    if ((tierPriority[tier] || 0) > (tierPriority[highest] || 0)) {
      highest = tier;
    }
  }

  return { tier: highest, files: fileMap };
}

// --- Check docs drift ---
function checkDocsDrift(files: string[]): string[] {
  const violations: string[] = [];
  const triggers = policy.docsDriftRules.triggers;

  for (const [trigger, requiredDocs] of Object.entries(triggers)) {
    const triggerMatched = files.some((f) => minimatch(f, trigger));
    if (triggerMatched) {
      for (const doc of requiredDocs) {
        if (!files.includes(doc)) {
          violations.push(`Changed ${trigger} but missing update to ${doc}`);
        }
      }
    }
  }

  return violations;
}

// --- Check browser evidence requirements ---
function checkBrowserEvidence(files: string[]): { required: boolean; valid: boolean; errors: string[] } {
  const evidence = policy.evidenceRequirements.browserEvidence;
  const errors: string[] = [];

  const needsEvidence = files.some((f) =>
    evidence.requiredFor.some((pattern) => minimatch(f, pattern))
  );

  if (!needsEvidence) {
    return { required: false, valid: true, errors: [] };
  }

  // Check manifest exists
  const manifestPath = path.resolve(__dirname, "..", evidence.manifestPath);
  if (!fs.existsSync(manifestPath)) {
    errors.push(`Browser evidence manifest not found: ${evidence.manifestPath}`);
    return { required: true, valid: false, errors };
  }

  // Check manifest freshness
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
  const age = (Date.now() - new Date(manifest.timestamp).getTime()) / 60000;
  if (age > evidence.maxAgeMinutes) {
    errors.push(`Browser evidence is ${Math.round(age)}m old (max: ${evidence.maxAgeMinutes}m)`);
  }

  // Check required assertions
  for (const assertion of evidence.assertions || []) {
    if (!manifest.assertions?.[assertion]) {
      errors.push(`Missing browser evidence assertion: ${assertion}`);
    }
  }

  return { required: true, valid: errors.length === 0, errors };
}

// --- Main ---
async function main() {
  console.log("🏭 Code Factory — Risk Policy Gate\n");

  const files = getChangedFiles();
  if (files.length === 0) {
    console.log("✅ No changed files detected.");
    process.exit(0);
  }

  console.log(`📁 ${files.length} changed files\n`);

  // Compute risk tier
  const { tier, files: fileMap } = computeHighestTier(files);
  const tierConfig = policy.riskTiers[tier];

  console.log(`⚡ Highest risk tier: ${tier.toUpperCase()}`);
  console.log(`   ${tierConfig.description}\n`);

  // Log file→tier mapping
  for (const [file, fileTier] of Object.entries(fileMap)) {
    const icon = fileTier === "critical" ? "🔴" : fileTier === "high" ? "🟠" : fileTier === "medium" ? "🟡" : "🟢";
    console.log(`   ${icon} ${fileTier.padEnd(8)} ${file}`);
  }
  console.log();

  // Required checks
  console.log(`📋 Required checks for ${tier}:`);
  for (const check of tierConfig.requiredChecks) {
    console.log(`   ☐ ${check}`);
  }
  console.log();

  // Docs drift
  const driftViolations = checkDocsDrift(files);
  if (driftViolations.length > 0) {
    console.log("⚠️  Docs drift violations:");
    for (const v of driftViolations) {
      console.log(`   ❌ ${v}`);
    }
    console.log();
  }

  // Browser evidence
  const evidence = checkBrowserEvidence(files);
  if (evidence.required) {
    if (evidence.valid) {
      console.log("🖥️  Browser evidence: ✅ Valid\n");
    } else {
      console.log("🖥️  Browser evidence: ❌ FAILED");
      for (const e of evidence.errors) {
        console.log(`   ${e}`);
      }
      console.log();
    }
  }

  // Human approval check
  if (tierConfig.requireHumanApproval) {
    console.log("👤 Human approval REQUIRED for this tier\n");
  }

  // Output for CI
  const output = {
    tier,
    requiredChecks: tierConfig.requiredChecks,
    requireHumanApproval: tierConfig.requireHumanApproval,
    maxRemediationAttempts: tierConfig.maxRemediationAttempts,
    docsDriftViolations: driftViolations,
    browserEvidence: evidence,
    files: fileMap,
  };

  // Set GitHub Actions outputs
  if (process.env.GITHUB_OUTPUT) {
    const outputFile = process.env.GITHUB_OUTPUT;
    fs.appendFileSync(outputFile, `tier=${tier}\n`);
    fs.appendFileSync(outputFile, `required-checks=${JSON.stringify(tierConfig.requiredChecks)}\n`);
    fs.appendFileSync(outputFile, `require-human-approval=${tierConfig.requireHumanApproval}\n`);
    fs.appendFileSync(outputFile, `gate-result=${JSON.stringify(output)}\n`);
  }

  // Fail if docs drift or evidence issues
  const hasFailures = driftViolations.length > 0 || (evidence.required && !evidence.valid);
  if (hasFailures) {
    console.log("❌ GATE FAILED — Fix issues above before CI proceeds.");
    process.exit(1);
  }

  console.log("✅ GATE PASSED — CI may proceed.");
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
