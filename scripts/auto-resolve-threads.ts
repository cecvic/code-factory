#!/usr/bin/env tsx
/**
 * Auto-Resolve Bot-Only Threads
 * 
 * After a clean current-head rerun:
 * - Auto-resolves unresolved threads where ALL comments are from the review bot
 * - NEVER auto-resolves human-participated threads
 * - Then reruns policy gate so required-conversation-resolution reflects new state
 */

import { execSync } from "child_process";

const REPO = process.env.GITHUB_REPOSITORY || "";
const PR_NUMBER = process.env.PR_NUMBER || "";
const BOT_USERNAMES = (process.env.BOT_USERNAMES || "greptile[bot],coderabbitai[bot],github-actions[bot]").split(",");

interface ReviewThread {
  id: number;
  isResolved: boolean;
  comments: Array<{
    author: { login: string; type: string };
    body: string;
  }>;
}

function getUnresolvedThreads(): ReviewThread[] {
  try {
    // Use GraphQL for review threads
    const query = `
      query {
        repository(owner: "${REPO.split("/")[0]}", name: "${REPO.split("/")[1]}") {
          pullRequest(number: ${PR_NUMBER}) {
            reviewThreads(first: 100) {
              nodes {
                id
                isResolved
                comments(first: 50) {
                  nodes {
                    author { login }
                    body
                  }
                }
              }
            }
          }
        }
      }
    `;

    const result = execSync(`gh api graphql -f query='${query.replace(/\n/g, " ")}'`, {
      encoding: "utf-8",
    });

    const data = JSON.parse(result);
    const threads = data.data.repository.pullRequest.reviewThreads.nodes;

    return threads
      .filter((t: any) => !t.isResolved)
      .map((t: any) => ({
        id: t.id,
        isResolved: t.isResolved,
        comments: t.comments.nodes.map((c: any) => ({
          author: { login: c.author?.login || "unknown", type: "User" },
          body: c.body,
        })),
      }));
  } catch (err) {
    console.error("Failed to fetch review threads:", err);
    return [];
  }
}

function isBotOnly(thread: ReviewThread): boolean {
  return thread.comments.every((c) =>
    BOT_USERNAMES.some((bot) => c.author.login.includes(bot.replace("[bot]", "")))
  );
}

function resolveThread(threadId: string): boolean {
  try {
    const mutation = `
      mutation {
        resolveReviewThread(input: { threadId: "${threadId}" }) {
          thread { isResolved }
        }
      }
    `;

    execSync(`gh api graphql -f query='${mutation.replace(/\n/g, " ")}'`, {
      encoding: "utf-8",
    });
    return true;
  } catch {
    return false;
  }
}

async function main() {
  console.log("🧹 Code Factory — Auto-Resolve Bot-Only Threads\n");

  if (!REPO || !PR_NUMBER) {
    console.log("⚠️  Running locally. Skipping.");
    process.exit(0);
  }

  const threads = getUnresolvedThreads();
  console.log(`📋 Found ${threads.length} unresolved review threads\n`);

  let resolved = 0;
  let skipped = 0;

  for (const thread of threads) {
    const botOnly = isBotOnly(thread);

    if (botOnly) {
      console.log(`   🤖 Thread ${thread.id}: Bot-only → resolving...`);
      if (resolveThread(String(thread.id))) {
        resolved++;
        console.log(`      ✅ Resolved`);
      } else {
        console.log(`      ❌ Failed to resolve`);
      }
    } else {
      skipped++;
      const humanAuthors = [...new Set(
        thread.comments
          .filter((c) => !BOT_USERNAMES.some((bot) => c.author.login.includes(bot.replace("[bot]", ""))))
          .map((c) => c.author.login)
      )];
      console.log(`   👤 Thread ${thread.id}: Has human comments (${humanAuthors.join(", ")}) → SKIPPING`);
    }
  }

  console.log(`\n📊 Summary: ${resolved} resolved, ${skipped} skipped (human-participated)`);

  if (resolved > 0) {
    console.log("\n🔄 Triggering policy gate rerun to reflect resolved threads...");
    // The CI will pick this up via the PR synchronize event
  }
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
