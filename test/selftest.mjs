// Builds a throwaway repo with worktrees and branches in every state, runs the cleanup on it,
// and checks what went and what stayed. Run: node test/selftest.mjs
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const script = fileURLToPath(new URL("../index.mjs", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "claude-cleaner-selftest-"));
const env = {
  ...process.env,
  HOME: root,
  USERPROFILE: root,
  CLAUDE_CLEANER_STATE_DIR: join(root, "state"),
  GIT_AUTHOR_NAME: "selftest",
  GIT_AUTHOR_EMAIL: "selftest@example.invalid",
  GIT_COMMITTER_NAME: "selftest",
  GIT_COMMITTER_EMAIL: "selftest@example.invalid",
};

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  assert.equal(result.status, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function commit(cwd, file) {
  writeFileSync(join(cwd, file), file);
  git(cwd, "add", file);
  git(cwd, "commit", "-qm", file);
}

const branches = (repo) => git(repo, "for-each-ref", "refs/heads", "--format=%(refname:short)").split("\n");

try {
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  const worktree = (name) => join(root, `wt-${name}`);
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", origin, repo);
  git(repo, "checkout", "-q", "-b", "main");
  commit(repo, "readme.txt");
  git(repo, "push", "-q", "-u", "origin", "main");

  git(repo, "worktree", "add", "-q", "-b", "squashed", worktree("squashed"), "main");
  commit(worktree("squashed"), "feature.txt");
  git(repo, "merge", "-q", "--squash", "squashed");
  git(repo, "commit", "-qm", "squash merge");
  git(repo, "push", "-q");

  git(repo, "worktree", "add", "-q", "-b", "unmerged", worktree("unmerged"), "main");
  commit(worktree("unmerged"), "wip.txt");
  git(repo, "worktree", "add", "-q", "-b", "dirty", worktree("dirty"), "main");
  writeFileSync(join(worktree("dirty"), "untracked.txt"), "x");
  git(repo, "worktree", "add", "-q", "-b", "with-env", worktree("with-env"), "main");
  writeFileSync(join(worktree("with-env"), ".gitignore"), ".env\n");
  git(worktree("with-env"), "add", ".gitignore");
  git(worktree("with-env"), "commit", "-qm", "ignore env");
  git(repo, "merge", "-q", "with-env");
  git(repo, "push", "-q");
  writeFileSync(join(worktree("with-env"), ".env"), "SECRET=1");
  git(repo, "worktree", "add", "-q", "-b", "locked", worktree("locked"), "main");
  git(repo, "worktree", "lock", worktree("locked"));
  git(repo, "branch", "old-merged", "main");
  git(repo, "branch", "old-unmerged", "unmerged");

  // Per-repo settings from the user file (HOME is `root` here), as a repo that cannot commit a config would use.
  mkdirSync(join(root, ".claude"));
  writeFileSync(join(root, ".claude", "claude-cleaner-hook.json"), JSON.stringify({ repos: { [repo]: { idleHours: 0, agentNote: "Archive merged sessions." } } }));

  const dry = spawnSync(process.execPath, [script, "--run", repo, "--dry-run"], { env, encoding: "utf8" });
  assert.match(dry.stdout, /worktree would go · .*wt-squashed/);
  assert.ok(existsSync(worktree("squashed")), "a dry run deletes nothing");

  const live = spawnSync(process.execPath, [script, "--run", repo, "--force"], { env, encoding: "utf8" });
  const log = live.stdout;
  assert.equal(live.status, 0, log + live.stderr);
  assert.ok(!existsSync(worktree("squashed")), `squash-merged worktree removed\n${log}`);
  assert.ok(existsSync(worktree("unmerged")), "worktree with unmerged work kept");
  assert.ok(existsSync(worktree("dirty")), "worktree with uncommitted changes kept");
  assert.ok(existsSync(worktree("with-env")), "worktree holding a .env kept");
  assert.ok(existsSync(worktree("locked")), "locked worktree kept");
  const left = branches(repo);
  for (const kept of ["main", "unmerged", "dirty", "with-env", "locked", "old-unmerged"]) assert.ok(left.includes(kept), `branch ${kept} kept`);
  for (const gone of ["squashed", "old-merged"]) assert.ok(!left.includes(gone), `branch ${gone} deleted`);

  const hook = (command) => spawnSync(process.execPath, [script], { env, encoding: "utf8", input: JSON.stringify({ cwd: repo, tool_input: { command } }) }).stdout;
  assert.equal(hook("git status"), "", "a non-push command does nothing");
  assert.equal(hook("git push --dry-run"), "", "a dry-run push does nothing");
  assert.equal(hook("git commit -F - <<'EOF'\nmention git push here\nEOF"), "", "a heredoc that mentions git push does nothing");
  assert.equal(hook("git commit -F - @'\nmention git push here\n'@"), "", "a PowerShell here-string that mentions git push does nothing");
  assert.match(hook("git add . && git push origin HEAD"), /started a background cleanup.*Archive merged sessions\./);

  console.log("selftest passed");
} finally {
  // The hook check above starts a detached run that holds the log open for a moment.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
