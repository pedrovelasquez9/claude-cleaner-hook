// Removes linked worktrees whose work is already in the default branch and that nobody is using.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { git, ignoredFiles, isContainedIn, isDirty, lastActivityMs, listWorktrees } from "./git.mjs";
import { hourMs, mentionsPath, normalizePath, removeDirectory } from "./platform.mjs";
import { listProcesses } from "./processes.mjs";

const localSecret = /(^|\/)(\.env[^/]*|settings\.local\.json)$/;

function whyKeep(worktree, { repoRoot, base, config }, protectedPaths, running) {
  if (protectedPaths.some((path) => mentionsPath(path, worktree.path))) return "main checkout or where the push ran";
  if (worktree.locked) return "locked";
  if (Date.now() - lastActivityMs(worktree.path) < config.idleHours * hourMs) return "recent git activity";
  if (isDirty(worktree.path)) return "uncommitted changes";
  if (!isContainedIn(repoRoot, base, worktree.head)) return `work not in ${base}`;
  if (ignoredFiles(worktree.path).some((file) => localSecret.test(file.replace(/\/$/, "")))) return "holds a .env or settings.local.json";
  if (running.some(({ command }) => mentionsPath(command, worktree.path))) return "a process runs in it";
  return null;
}

const isRegistered = (repoRoot, path) => listWorktrees(repoRoot).some((worktree) => normalizePath(worktree.path) === normalizePath(path));

function remove(worktree, repoRoot) {
  const removed = git(["worktree", "remove", worktree.path], repoRoot);
  if (!removed.ok && isRegistered(repoRoot, worktree.path)) {
    return console.log(`worktree kept · ${worktree.path} · git refused: ${removed.err.split("\n").at(-1)}`);
  }
  const leftover = existsSync(worktree.path) ? ` · leftover folder ${removeDirectory(worktree.path) ? "deleted" : "NOT deleted"}` : "";
  console.log(`worktree removed · ${worktree.path}${leftover}`);
}

export function cleanMergedWorktrees(context) {
  const { repoRoot, keep, config, dryRun } = context;
  const skipped = config.skipWorktreeDirs.map((dir) => normalizePath(resolve(repoRoot, dir)));
  const running = listProcesses();
  const [main, ...linked] = listWorktrees(repoRoot);
  for (const worktree of linked) {
    if (!existsSync(worktree.path) || skipped.some((dir) => normalizePath(worktree.path).startsWith(`${dir}/`))) continue;
    const reason = whyKeep(worktree, context, [main.path, ...keep], running);
    if (reason) console.log(`worktree kept · ${worktree.path} · ${reason}`);
    else if (dryRun) console.log(`worktree would go · ${worktree.path}`);
    else remove(worktree, repoRoot);
  }
  if (!dryRun) git(["worktree", "prune"], repoRoot);
  console.log("");
}
