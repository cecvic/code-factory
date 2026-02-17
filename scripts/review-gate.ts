#!/usr/bin/env tsx
/**
 * Review Gate — Validates code review agent state for current HEAD SHA
 * 
 * Enforces current-head SHA discipline:
 * - Waits for review check run on headSha
 * - Ignores stale summary comments tied to older SHAs
 * - Fails if latest review run is non-success or times out
 */

import { execSync } from "child_process";

const REVIEW_CHECK_NAME = process.env.REVIEW_CHECK_NAME || "code-review";
const TIMEOUT_MINUTES = parseInt(process.env.REVIEW_TIMEOUT_MINUTES || "20");
const POLL_INTERVAL_MS = 15000; // 15 seconds
const PR_NUMBER = process.env.PR_NUMBER || "";
const REPO = process.env.GITHUB_REPOSITORY || "";

interface CheckRun {
  name: string;
  status: string;
  conclusion: string | null;
  head_sha: string;
  started_at: string;
  completed_at: string | null;
}

function getCurrentHeadSHA(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  return execSync("git rev-parse HEAD", { encoding: "utf-8" }).trim();
}

function getCheckRuns(headSha: string): CheckRun[] {
  try {
    const result = execSync(
      `gh api repos/${REPO}/commits/${headSha}/check-runs --jq '.check_runs'`,
      { encoding: "utf-8" }
    );
    return JSON.parse(result);
  } catch {
    return [];
  }
}

function getReviewComments(): Array<{ body: string; created_at: string }> {
  try {
    const result = execSync(
      `gh api repos/${REPO}/issues/${PR_NUMBER}/comments --jq '[.[] | select(.user.type == "Bot") | {body: .body, created_at: .created_at}]'`,
      { encoding: "utf-8" }
    );
    return JSON.parse(result);
  } catch {
    return [];
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForReviewCheck(headSha: string): Promise<{ success: boolean; message: string }> {
  const deadline = Date.now() + TIMEOUT_MINUTES * 60 * 1000;
  const shortSha = headSha.slice(0, 7);

  console.log(`⏳ Waiting for "${REVIEW_CHECK_NAME}" on ${shortSha} (timeout: ${TIMEOUT_MINUTES}m)\n`);

  while (Date.now() < deadline) {
    const checks = getCheckRuns(headSha);
    const reviewCheck = checks.find((c) => c.name === REVIEW_CHECK_NAME);

    if (reviewCheck) {
      if (reviewCheck.status === "completed") {
        if (reviewCheck.conclusion === "success") {
          return { success: true, message: `Review check passed on ${shortSha}` };
        } else {
          return {
            success: false,
            message: `Review check ${reviewCheck.conclusion} on ${shortSha}`,
          };
        }
      }
      console.log(`   ⏳ Review check status: ${reviewCheck.status}...`);
    } else {
      console.log(`   ⏳ Review check not found yet...`);
    }

    await sleep(POLL_INTERVAL_MS);
  }

  return { success: false, message: `Review check timed out after ${TIMEOUT_MINUTES}m on ${shortSha}` };
}

function checkForActionableFindings(headSha: string): { hasFindings: boolean; findings: string[] } {
  const comments = getReviewComments();
  const shortSha = headSha.slice(0, 7);
  const findings: string[] = [];

  // Only consider comments that reference the current HEAD SHA
  const currentComments = comments.filter((c) => c.body.includes(shortSha) || c.body.includes(headSha));

  for (const comment of currentComments) {
    const body = comment.body.toLowerCase();

    // Treat vulnerability language as actionable
    const actionablePatterns = [
      /vulnerabilit/,
      /security\s*(issue|risk|concern|flaw)/,
      /sql\s*injection/,
      /xss/,
      /csrf/,
      /race\s*condition/,
      /buffer\s*overflow/,
      /unhandled\s*(error|exception)/,
      /hardcoded\s*(secret|password|key|token)/,
      /severity:\s*(high|critical)/,
    ];

    for (const pattern of actionablePatterns) {
      if (pattern.test(body)) {
        findings.push(`Actionable finding in review comment: ${comment.body.slice(0, 100)}...`);
        break;
      }
    }

    // Treat weak-confidence summaries as actionable too
    if (/might\s*(be|have|cause)|could\s*lead\s*to|potential(ly)?/i.test(body) && /security|vulnerability|risk/i.test(body)) {
      findings.push(`Weak-confidence security finding: ${comment.body.slice(0, 100)}...`);
    }
  }

  return { hasFindings: findings.length > 0, findings };
}

async function main() {
  console.log("🔍 Code Factory — Review Gate\n");

  const headSha = getCurrentHeadSHA();
  console.log(`📌 Current HEAD: ${headSha.slice(0, 7)}\n`);

  if (!REPO || !PR_NUMBER) {
    console.log("⚠️  Running locally (no GITHUB_REPOSITORY or PR_NUMBER). Skipping remote checks.");
    console.log("✅ Local review gate passed (dry run).\n");
    process.exit(0);
  }

  // Step 1: Wait for review check on current HEAD
  const reviewResult = await waitForReviewCheck(headSha);
  console.log();

  if (!reviewResult.success) {
    console.log(`❌ ${reviewResult.message}`);
    process.exit(1);
  }

  console.log(`✅ ${reviewResult.message}\n`);

  // Step 2: Check for actionable findings
  const { hasFindings, findings } = checkForActionableFindings(headSha);

  if (hasFindings) {
    console.log("⚠️  Actionable findings detected:");
    for (const f of findings) {
      console.log(`   ❌ ${f}`);
    }
    console.log("\n❌ Review gate FAILED — remediation required.");
    process.exit(1);
  }

  console.log("✅ No actionable findings for current HEAD.");
  console.log("✅ Review gate PASSED.\n");
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
