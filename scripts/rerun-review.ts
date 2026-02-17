#!/usr/bin/env tsx
/**
 * Single Rerun-Comment Writer with SHA Dedupe
 * 
 * Canonical rerun requester — dedupes by marker + sha:<head>
 * Prevents duplicate bot comments and race conditions.
 */

import { execSync } from "child_process";

const REPO = process.env.GITHUB_REPOSITORY || "";
const PR_NUMBER = process.env.PR_NUMBER || "";
const REVIEW_BOT = process.env.REVIEW_BOT_NAME || "@greptile";
const MARKER = "<!-- code-factory-review-rerun -->";

function getCurrentHeadSHA(): string {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
  return execSync("git rev-parse HEAD", { encoding: "utf-8" }).trim();
}

function getExistingComments(): Array<{ body: string; id: number }> {
  try {
    const result = execSync(
      `gh api repos/${REPO}/issues/${PR_NUMBER}/comments --jq '[.[] | {body: .body, id: .id}]'`,
      { encoding: "utf-8" }
    );
    return JSON.parse(result);
  } catch {
    return [];
  }
}

function postComment(body: string): void {
  execSync(
    `gh api repos/${REPO}/issues/${PR_NUMBER}/comments -f body='${body.replace(/'/g, "'\\''")}'`,
    { encoding: "utf-8" }
  );
}

async function main() {
  console.log("🔄 Code Factory — Review Rerun Request\n");

  if (!REPO || !PR_NUMBER) {
    console.log("⚠️  Running locally. Skipping.");
    process.exit(0);
  }

  const headSha = getCurrentHeadSHA();
  const shortSha = headSha.slice(0, 7);
  const trigger = `sha:${headSha}`;

  console.log(`📌 Current HEAD: ${shortSha}`);

  // Check if we already requested a rerun for this SHA
  const comments = getExistingComments();
  const alreadyRequested = comments.some(
    (c) => c.body.includes(MARKER) && c.body.includes(trigger)
  );

  if (alreadyRequested) {
    console.log(`✅ Rerun already requested for ${shortSha}. Skipping duplicate.\n`);
    process.exit(0);
  }

  // Post the rerun request
  const body = `${MARKER}\n${REVIEW_BOT} please re-review\n${trigger}`;
  console.log(`📝 Posting rerun request for ${shortSha}...`);
  postComment(body);
  console.log(`✅ Rerun requested for ${shortSha}\n`);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
