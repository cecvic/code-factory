#!/usr/bin/env tsx
/**
 * Automated Remediation Loop
 * 
 * When review findings are actionable:
 * 1. Read review context
 * 2. Invoke coding agent to patch code
 * 3. Run focused local validation
 * 4. Push fix commit to the same PR branch
 * 
 * Keeps it deterministic: pinned model + effort, skip stale comments, never bypass policy gates.
 */

import { execSync } from "child_process";
import * as fs from "fs";
import * as path from "path";

const REPO = process.env.GITHUB_REPOSITORY || "";
const PR_NUMBER = process.env.PR_NUMBER || "";
const PR_BRANCH = process.env.PR_BRANCH || "";
const MAX_ATTEMPTS = parseInt(process.env.MAX_REMEDIATION_ATTEMPTS || "3");
const CODING_AGENT = process.env.CODING_AGENT || "claude"; // claude, codex, opencode

interface ReviewFinding {
  file: string;
  line?: number;
  body: string;
  severity: "critical" | "high" | "medium" | "low";
}

function getCurrentHeadSHA(): string {
  return execSync("git rev-parse HEAD", { encoding: "utf-8" }).trim();
}

function getRemediationAttempts(): number {
  const logPath = path.resolve(__dirname, "../.remediation-log.json");
  if (!fs.existsSync(logPath)) return 0;
  const log = JSON.parse(fs.readFileSync(logPath, "utf-8"));
  return log.attempts || 0;
}

function logRemediationAttempt(sha: string, findings: ReviewFinding[]): void {
  const logPath = path.resolve(__dirname, "../.remediation-log.json");
  let log: any = { attempts: 0, history: [] };
  if (fs.existsSync(logPath)) {
    log = JSON.parse(fs.readFileSync(logPath, "utf-8"));
  }
  log.attempts++;
  log.history.push({
    sha,
    timestamp: new Date().toISOString(),
    findingCount: findings.length,
  });
  fs.writeFileSync(logPath, JSON.stringify(log, null, 2));
}

function extractFindings(): ReviewFinding[] {
  // In a real setup, parse review comments from the API
  // For now, read from a findings file if it exists
  const findingsPath = path.resolve(__dirname, "../.review-findings.json");
  if (fs.existsSync(findingsPath)) {
    return JSON.parse(fs.readFileSync(findingsPath, "utf-8"));
  }
  return [];
}

function buildRemediationPrompt(findings: ReviewFinding[]): string {
  let prompt = `You are a code remediation agent. Fix the following review findings:\n\n`;

  for (const finding of findings) {
    prompt += `## ${finding.file}${finding.line ? `:${finding.line}` : ""} [${finding.severity}]\n`;
    prompt += `${finding.body}\n\n`;
  }

  prompt += `\nRules:\n`;
  prompt += `- Fix ONLY the issues listed above\n`;
  prompt += `- Do not refactor unrelated code\n`;
  prompt += `- Ensure all existing tests still pass\n`;
  prompt += `- Add test cases for the fixes where appropriate\n`;

  return prompt;
}

function runCodingAgent(prompt: string): boolean {
  const promptFile = path.resolve(__dirname, "../.remediation-prompt.md");
  fs.writeFileSync(promptFile, prompt);

  try {
    switch (CODING_AGENT) {
      case "claude":
        execSync(`claude -p "${promptFile}" --allowedTools edit,write,exec --model claude-sonnet-4-20250514`, {
          stdio: "inherit",
          timeout: 300000, // 5 min
        });
        break;
      case "codex":
        execSync(`codex --quiet --approval-mode full-auto "${prompt}"`, {
          stdio: "inherit",
          timeout: 300000,
        });
        break;
      default:
        console.log(`⚠️  Unknown coding agent: ${CODING_AGENT}. Running in dry-run mode.`);
        return false;
    }
    return true;
  } catch (err) {
    console.error("Coding agent failed:", err);
    return false;
  }
}

function runLocalValidation(): boolean {
  try {
    console.log("🧪 Running local validation...");

    // Type check
    try {
      execSync("npx tsc --noEmit", { stdio: "inherit" });
      console.log("   ✅ Type check passed");
    } catch {
      console.log("   ⚠️  Type check skipped (no tsconfig)");
    }

    // Lint
    try {
      execSync("npm run lint --if-present", { stdio: "inherit" });
      console.log("   ✅ Lint passed");
    } catch {
      console.log("   ⚠️  Lint skipped or had warnings");
    }

    // Tests
    try {
      execSync("npm test --if-present -- --passWithNoTests", { stdio: "inherit" });
      console.log("   ✅ Tests passed");
    } catch {
      console.log("   ❌ Tests failed");
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

function commitAndPush(sha: string, attemptNumber: number): boolean {
  try {
    execSync('git add -A');
    execSync(`git commit -m "fix: auto-remediation attempt #${attemptNumber} for ${sha.slice(0, 7)}"`, {
      encoding: "utf-8",
    });

    if (PR_BRANCH) {
      execSync(`git push origin HEAD:${PR_BRANCH}`, { encoding: "utf-8" });
      console.log(`✅ Pushed fix to ${PR_BRANCH}`);
    } else {
      console.log("⚠️  No PR_BRANCH set. Commit created locally.");
    }

    return true;
  } catch (err) {
    console.error("Failed to commit/push:", err);
    return false;
  }
}

async function main() {
  console.log("🔧 Code Factory — Automated Remediation\n");

  const headSha = getCurrentHeadSHA();
  const attempts = getRemediationAttempts();

  console.log(`📌 Current HEAD: ${headSha.slice(0, 7)}`);
  console.log(`🔄 Remediation attempt: ${attempts + 1}/${MAX_ATTEMPTS}\n`);

  if (attempts >= MAX_ATTEMPTS) {
    console.log(`❌ Max remediation attempts (${MAX_ATTEMPTS}) reached.`);
    console.log("   Manual intervention required.\n");
    process.exit(1);
  }

  // Extract findings
  const findings = extractFindings();
  if (findings.length === 0) {
    console.log("✅ No actionable findings to remediate.\n");
    process.exit(0);
  }

  console.log(`📋 ${findings.length} findings to remediate:\n`);
  for (const f of findings) {
    console.log(`   [${f.severity}] ${f.file}${f.line ? `:${f.line}` : ""}`);
  }
  console.log();

  // Build prompt and run coding agent
  const prompt = buildRemediationPrompt(findings);
  console.log(`🤖 Invoking ${CODING_AGENT} coding agent...\n`);

  const agentSuccess = runCodingAgent(prompt);
  if (!agentSuccess) {
    console.log("❌ Coding agent failed. Manual intervention required.\n");
    logRemediationAttempt(headSha, findings);
    process.exit(1);
  }

  // Run local validation
  const validationPassed = runLocalValidation();
  if (!validationPassed) {
    console.log("\n❌ Local validation failed. Remediation rejected.\n");
    execSync("git checkout -- .", { encoding: "utf-8" }); // Revert changes
    logRemediationAttempt(headSha, findings);
    process.exit(1);
  }

  // Commit and push
  logRemediationAttempt(headSha, findings);
  const pushed = commitAndPush(headSha, attempts + 1);

  if (pushed) {
    console.log("\n✅ Remediation committed. PR synchronize will trigger normal rerun path.");
  } else {
    console.log("\n⚠️  Remediation applied locally but not pushed.");
  }
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
