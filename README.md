# 🏭 Code Factory

**Agent auto-write & review pipeline. 100% of your code written and reviewed by AI agents with deterministic, auditable standards.**

Based on [Ryan Carson's Code Factory pattern](https://x.com/ryancarson/status/2023452909883609111) (788K views, 7.9K bookmarks).

## How It Works

```
Coding Agent writes code
        ↓
Risk Policy Gate (preflight)
        ↓
CI Fanout (tests, security, browser evidence)
        ↓
Code Review Agent validates PR
        ↓
Findings? → Remediation Agent fixes → Rerun
        ↓
Clean? → Auto-resolve bot threads → Merge
```

## Quick Start

```bash
# Install dependencies
npm install

# Run the risk policy gate locally
npm run gate

# Run review gate (needs GitHub context)
npm run review-gate
```

## The 7-Step Pattern

1. **`risk-policy.json`** — Single machine-readable contract defining risk tiers, required checks, and merge policy
2. **Preflight Gate** — `risk-policy-gate.yml` runs before expensive CI
3. **SHA Discipline** — Review state valid only for current HEAD commit
4. **Dedupe Reruns** — Single canonical rerun writer prevents duplicate bot comments
5. **Auto-Remediation** — Coding agent reads review → patches → validates → pushes fix
6. **Auto-Resolve Threads** — Bot-only threads resolved after clean rerun (never human threads)
7. **Browser Evidence** — UI changes require machine-verifiable evidence manifests

## Integrations

### Code Review Agent (pick one)
- **Greptile** — Add to GitHub App, set `REVIEW_CHECK_NAME=greptile`
- **CodeRabbit** — Add to GitHub App, set `REVIEW_CHECK_NAME=coderabbitai`
- **Custom** — Any agent that creates a GitHub check run

### Coding Agent (for remediation)
- **Claude Code** — `CODING_AGENT=claude`
- **Codex** — `CODING_AGENT=codex`

## File Structure

```
code-factory/
├── risk-policy.json              # The contract
├── scripts/
│   ├── risk-policy-gate.ts       # Preflight gate
│   ├── review-gate.ts            # SHA-disciplined review check
│   ├── rerun-review.ts           # Dedupe rerun requests
│   ├── auto-resolve-threads.ts   # Resolve bot-only threads
│   └── remediate.ts              # Automated fix loop
├── .github/workflows/
│   ├── risk-policy-gate.yml      # Gate → CI fanout
│   ├── review-rerun.yml          # Review rerun orchestration
│   ├── auto-resolve-threads.yml  # Thread cleanup
│   └── remediate.yml             # Manual trigger remediation
├── evidence/                     # Browser evidence manifests
└── docs/                         # Documentation
```

## Customization

### Add your own risk tiers
Edit `risk-policy.json` to match your codebase structure.

### Change the review agent
Update `BOT_USERNAMES` in the workflows and `REVIEW_CHECK_NAME` env var.

### Adjust remediation limits
Set `maxRemediationAttempts` per tier in `risk-policy.json`.

## License

MIT
