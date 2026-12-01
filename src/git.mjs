// Read-only git queries the cleanup steps decide with.
import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export function git(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { ok: result.status === 0, out: (result.stdout ?? "").trim(), err: (result.stderr ?? "").trim() };
}

// The main checkout's root, also when `directory` is inside a linked worktree.
export function repoRootOf(directory) {
  const commonDir = git(["-C", directory, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return commonDir.ok ? resolve(commonDir.out, "..") : null;
}

export function defaultBranch(repoRoot) {
  git(["fetch", "--prune", "--quiet", "origin"], repoRoot);
  const head = git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], repoRoot);
  if (head.ok) return head.out;
  return ["origin/main", "origin/master"].find((ref) => git(["rev-parse", "--verify", "--quiet", ref], repoRoot).ok) ?? null;
}

// Squash-merge aware: merging `rev` into `base` changes nothing when all of rev's changes are already there.
export function isContainedIn(repoRoot, base, rev) {
  const merged = git(["merge-tree", "--write-tree", base, rev], repoRoot);
  return merged.ok && merged.out.split("\n")[0] === git(["rev-parse", `${base}^{tree}`], repoRoot).out;
}

export function listWorktrees(repoRoot) {
  return git(["worktree", "list", "--porcelain"], repoRoot).out.split(/\n\s*\n/).filter(Boolean).map((block) => {
    const fields = Object.fromEntries(block.split("\n").map((line) => [line.split(" ")[0], line.slice(line.indexOf(" ") + 1)]));
    return { path: resolve(fields.worktree), head: fields.HEAD, branch: fields.branch?.replace("refs/heads/", ""), locked: "locked" in fields };
  });
}

// Newest mtime of the worktree's index, HEAD and HEAD reflog. Read it before any `git status`,
// which refreshes the index.
export function lastActivityMs(worktreePath) {
  const gitDir = git(["--no-optional-locks", "rev-parse", "--absolute-git-dir"], worktreePath).out;
  return Math.max(0, ...["index", "HEAD", join("logs", "HEAD")].map((file) => join(gitDir, file)).filter(existsSync).map((file) => statSync(file).mtimeMs));
}

// When the branch was last created or moved, from its own reflog (its tip's commit date can be much older).
export function branchLastMovedMs(repoRoot, branch) {
  const reflogTime = git(["log", "-g", "-1", "--date=unix", "--format=%gd", `refs/heads/${branch}`], repoRoot).out.match(/@\{(\d+)\}/)?.[1];
  return Number(reflogTime ?? git(["log", "-1", "--format=%ct", branch], repoRoot).out) * 1000;
}

export const isDirty = (worktreePath) => Boolean(git(["--no-optional-locks", "status", "--porcelain"], worktreePath).out);

export const ignoredFiles = (worktreePath) =>
  git(["ls-files", "--others", "--ignored", "--exclude-standard", "--directory"], worktreePath).out.split("\n").filter(Boolean);
