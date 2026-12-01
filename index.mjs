#!/usr/bin/env node
// claude-cleaner-hook · entry point and orchestrator.
//
//   Hook mode (stdin = PostToolUse JSON):  node index.mjs
//   Run now, by hand:                      node index.mjs --run <repo-root> [--force] [--dry-run] [--keep <path>]
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanMergedBranches } from "./src/branches.mjs";
import { cleanCaches } from "./src/caches.mjs";
import { runRepoCommands } from "./src/commands.mjs";
import { loadConfig } from "./src/config.mjs";
import { cleanDocker } from "./src/docker.mjs";
import { defaultBranch } from "./src/git.mjs";
import { killOrphanProcesses } from "./src/processes.mjs";
import { handleHookInput } from "./src/session.mjs";
import { acquireLock, markRun, ranWithin, releaseLock } from "./src/state.mjs";
import { cleanMergedWorktrees } from "./src/worktrees.mjs";

const needsBase = (step) => (context) =>
  context.base ? step(context) : console.log("no origin default branch: step skipped\n");

const steps = [
  ["docker", cleanDocker],
  ["repo commands", runRepoCommands],
  ["worktrees", needsBase(cleanMergedWorktrees)],
  ["branches", needsBase(cleanMergedBranches)],
  ["orphan processes", killOrphanProcesses],
  ["caches", cleanCaches],
];

function runCleanup(repoRoot, { force, dryRun, keep }) {
  const config = loadConfig(repoRoot);
  if (!force && !dryRun && ranWithin(config.throttleMinutes * 60 * 1000)) {
    return console.log(`ran less than ${config.throttleMinutes} min ago, skipped`);
  }
  if (!acquireLock()) return console.log("another cleanup is running, skipped");
  try {
    if (!dryRun) markRun();
    console.log(`cleanup${dryRun ? " (dry run)" : ""} of ${repoRoot} started ${new Date().toISOString()}\n`);
    const context = { repoRoot, base: defaultBranch(repoRoot), keep, config, dryRun };
    for (const [name, step] of steps) {
      try {
        step(context);
      } catch (error) {
        console.log(`${name} failed: ${error.message}\n`);
      }
    }
    console.log(`cleanup finished ${new Date().toISOString()}`);
  } finally {
    releaseLock();
  }
}

const args = process.argv.slice(2);
const valuesOf = (flag) => args.flatMap((value, index) => (args[index - 1] === flag ? [value] : []));
const runIndex = args.indexOf("--run");
if (runIndex !== -1) {
  runCleanup(resolve(args[runIndex + 1]), { force: args.includes("--force"), dryRun: args.includes("--dry-run"), keep: valuesOf("--keep") });
} else {
  handleHookInput(fileURLToPath(import.meta.url));
}
