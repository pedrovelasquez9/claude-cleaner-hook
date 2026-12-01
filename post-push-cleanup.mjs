#!/usr/bin/env node
// Claude Code PostToolUse hook: after a successful `git push` or `gh pr merge`, launch a detached
// cleanup of leftovers that hold no work: merged worktrees and branches, processes still running
// from a deleted worktree, old cache files and, when enabled, docker leftovers.
//
//   Hook mode (stdin = hook JSON):  node post-push-cleanup.mjs
//   Run now, by hand:               node post-push-cleanup.mjs --run <repo-root> [--force] [--dry-run] [--keep <path>]
//
// Config (optional, JSON, merged in this order): built-in defaults, ~/.claude/post-push-cleanup.json,
// <repo>/.claude/post-push-cleanup.json. See README.md.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const isWindows = process.platform === "win32";
const stateDir = process.env.POST_PUSH_CLEANUP_STATE_DIR ?? tmpdir();
const stampFile = join(stateDir, "claude-post-push-cleanup.stamp");
const lockFile = join(stateDir, "claude-post-push-cleanup.lock");
const logFile = join(stateDir, "claude-post-push-cleanup.log");
const registryFile = join(stateDir, "claude-post-push-cleanup.worktrees.json");
const hourMs = 60 * 60 * 1000;
const staleLockMs = 2 * hourMs;
const registryKeepMs = 7 * 24 * hourMs;
const protectedIgnored = /(^|\/)(\.env[^/]*|settings\.local\.json)$/;
const builtInTriggers = [/\bgit(?:\s+-[Cc]\s+\S+)*\s+push\b(?![^\n;&|]*--dry-run)/, /\bgh\s+pr\s+merge\b/];
const dryRun = process.argv.includes("--dry-run");

const defaults = {
  idleHours: 12,
  throttleMinutes: 20,
  docker: false,
  cacheDirs: [],
  cacheMaxAgeDays: 7,
  extraTriggers: [],
  skipWorktreeDirs: [],
  commands: [],
};

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

function loadConfig(repoRoot) {
  return {
    ...defaults,
    ...readJson(join(homedir(), ".claude", "post-push-cleanup.json")),
    ...(repoRoot ? readJson(join(repoRoot, ".claude", "post-push-cleanup.json")) : {}),
  };
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", shell: isWindows, timeout: 30 * 60 * 1000 });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  console.log(`$ ${command} ${args.join(" ")}  → exit ${result.status}\n${output.split("\n").slice(-15).join("\n")}\n`);
  return result.status === 0;
}

function git(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { ok: result.status === 0, out: (result.stdout ?? "").trim(), err: (result.stderr ?? "").trim() };
}

const normalize = (path) => (isWindows ? path.replaceAll("\\", "/").toLowerCase() : path).replace(/\/+$/, "");

function dockerCommand() {
  if (spawnSync("docker", ["version"], { shell: isWindows, stdio: "ignore" }).status === 0) return ["docker"];
  if (isWindows && spawnSync("wsl.exe", ["-e", "docker", "version"], { stdio: "ignore" }).status === 0) return ["wsl.exe", "-e", "docker"];
  return null;
}

function cleanDocker(config) {
  if (!config.docker) return console.log("docker: off (set \"docker\": true to enable)\n");
  if (dryRun) return console.log("docker: skipped in a dry run\n");
  const docker = dockerCommand();
  if (!docker) return console.log("docker: not reachable, skipped\n");
  const [command, ...prefix] = docker;
  run(command, [...prefix, "container", "prune", "-f", "--filter", "label!=com.docker.compose.project"]);
  run(command, [...prefix, "image", "prune", "-a", "-f"]);
  run(command, [...prefix, "builder", "prune", "-a", "-f"]);
}

function runRepoCommands(repoRoot, config) {
  for (const { run: live, dryRun: preview } of config.commands) {
    const argv = dryRun ? preview : live;
    if (argv?.length) run(argv[0], argv.slice(1), repoRoot);
  }
  if (!dryRun) git(["worktree", "prune"], repoRoot);
}

function defaultBranch(repoRoot) {
  git(["fetch", "--prune", "--quiet", "origin"], repoRoot);
  const head = git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], repoRoot);
  if (head.ok) return head.out;
  return ["origin/main", "origin/master"].find((ref) => git(["rev-parse", "--verify", "--quiet", ref], repoRoot).ok) ?? null;
}

// Squash-merge aware: merging `rev` into `base` changes nothing when all of rev's changes are already there.
function isContainedIn(repoRoot, base, rev) {
  const merged = git(["merge-tree", "--write-tree", base, rev], repoRoot);
  return merged.ok && merged.out.split("\n")[0] === git(["rev-parse", `${base}^{tree}`], repoRoot).out;
}

function listWorktrees(repoRoot) {
  return git(["worktree", "list", "--porcelain"], repoRoot).out.split(/\n\s*\n/).filter(Boolean).map((block) => {
    const fields = Object.fromEntries(block.split("\n").map((line) => [line.split(" ")[0], line.slice(line.indexOf(" ") + 1)]));
    return { path: resolve(fields.worktree), head: fields.HEAD, branch: fields.branch?.replace("refs/heads/", ""), locked: "locked" in fields };
  });
}

function processes() {
  const result = isWindows
    ? spawnSync("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId)`t$($_.CommandLine)\" }"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    : spawnSync("ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return (result.stdout ?? "").split("\n").map((line) => line.trim().match(/^(\d+)\s+(.*)$/)).filter(Boolean)
    .map(([, pid, command]) => ({ pid: Number(pid), command })).filter(({ pid }) => pid !== process.pid);
}

function mentions(command, path) {
  const haystack = normalize(command);
  const needle = normalize(path);
  for (let index = haystack.indexOf(needle); index !== -1; index = haystack.indexOf(needle, index + 1)) {
    const next = haystack[index + needle.length];
    if (next === undefined || /[/"'\s]/.test(next)) return true;
  }
  return false;
}

function lastGitActivity(worktree) {
  const gitDir = git(["--no-optional-locks", "rev-parse", "--absolute-git-dir"], worktree.path).out;
  return Math.max(0, ...["index", "HEAD", join("logs", "HEAD")].map((file) => join(gitDir, file)).filter(existsSync).map((file) => statSync(file).mtimeMs));
}

function removeDirectory(path) {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  } catch {}
  if (existsSync(path) && isWindows) {
    // Windows long paths (deep node_modules) defeat rmSync; mirroring an empty folder over them does not.
    const empty = mkdtempSync(join(tmpdir(), "cleanup-empty-"));
    spawnSync("robocopy", [empty, path, "/MIR", "/NFL", "/NDL", "/NJH", "/NJS", "/NP"], { stdio: "ignore" });
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
    rmSync(empty, { recursive: true, force: true });
  }
  return !existsSync(path);
}

function whyKeepWorktree(repoRoot, base, worktree, running, keep, idleMs) {
  if (keep.some((path) => mentions(path, worktree.path))) return "main checkout or where the push ran";
  if (worktree.locked) return "locked";
  // Before any git read: `git status` refreshes the index, and its mtime is the activity signal.
  if (Date.now() - lastGitActivity(worktree) < idleMs) return "recent git activity";
  if (git(["--no-optional-locks", "status", "--porcelain"], worktree.path).out) return "uncommitted changes";
  if (!isContainedIn(repoRoot, base, worktree.head)) return `work not in ${base}`;
  const ignored = git(["ls-files", "--others", "--ignored", "--exclude-standard", "--directory"], worktree.path).out.split("\n");
  if (ignored.some((file) => protectedIgnored.test(file.replace(/\/$/, "")))) return "holds a .env or settings.local.json";
  if (running.some(({ command }) => mentions(command, worktree.path))) return "a process runs in it";
  return null;
}

function cleanMergedWorktrees(repoRoot, base, keep, config) {
  const skipped = config.skipWorktreeDirs.map((dir) => normalize(resolve(repoRoot, dir)));
  const running = processes();
  const [main, ...others] = listWorktrees(repoRoot);
  for (const worktree of others) {
    if (skipped.some((dir) => normalize(worktree.path).startsWith(`${dir}/`))) continue;
    if (!existsSync(worktree.path)) continue;
    const reason = whyKeepWorktree(repoRoot, base, worktree, running, [main.path, ...keep], config.idleHours * hourMs);
    if (reason) {
      console.log(`worktree kept · ${worktree.path} · ${reason}`);
      continue;
    }
    if (dryRun) {
      console.log(`worktree would go · ${worktree.path}`);
      continue;
    }
    const removed = git(["worktree", "remove", worktree.path], repoRoot);
    if (!removed.ok && listWorktrees(repoRoot).some(({ path }) => normalize(path) === normalize(worktree.path))) {
      console.log(`worktree kept · ${worktree.path} · git refused: ${removed.err.split("\n").at(-1)}`);
      continue;
    }
    console.log(`worktree removed · ${worktree.path}${existsSync(worktree.path) ? ` · leftover folder ${removeDirectory(worktree.path) ? "deleted" : "NOT deleted"}` : ""}`);
  }
  if (!dryRun) git(["worktree", "prune"], repoRoot);
  console.log("");
}

function cleanMergedBranches(repoRoot, base, config) {
  const checkedOut = new Set(listWorktrees(repoRoot).map(({ branch }) => branch).filter(Boolean));
  const defaultName = base.replace(/^origin\//, "");
  const branches = git(["for-each-ref", "refs/heads", "--format=%(refname:short)"], repoRoot).out.split("\n").filter(Boolean);
  let deleted = 0;
  for (const branch of branches) {
    if (branch === defaultName || checkedOut.has(branch)) continue;
    // The branch's own reflog says when it was last created or moved; its tip's commit date does not.
    const reflogTime = git(["log", "-g", "-1", "--date=unix", "--format=%gd", `refs/heads/${branch}`], repoRoot).out.match(/@\{(\d+)\}/)?.[1];
    const lastTouch = Number(reflogTime ?? git(["log", "-1", "--format=%ct", branch], repoRoot).out) * 1000;
    if (Date.now() - lastTouch < config.idleHours * hourMs || !isContainedIn(repoRoot, base, branch)) continue;
    if (dryRun || git(["branch", "-D", branch], repoRoot).ok) {
      console.log(`branch ${dryRun ? "would go" : "deleted"} · ${branch}`);
      deleted += 1;
    }
  }
  console.log(`branches in ${base}: ${deleted}\n`);
}

// Worktree paths are remembered between runs so that a process started in one is recognised
// after its folder is gone (Windows hides a process's cwd; its command line names the folder).
function killOrphanProcesses(repoRoot) {
  const now = Date.now();
  const registry = readJson(registryFile);
  for (const { path } of listWorktrees(repoRoot)) registry[path] = now;
  const gone = Object.keys(registry).filter((path) => !existsSync(path));
  const orphans = gone.length ? processes().filter(({ command }) => gone.some((path) => mentions(command, path))) : [];
  for (const { pid, command } of orphans) {
    console.log(`orphan process ${dryRun ? "would be stopped" : "stopped"} · ${pid} · ${command.slice(0, 160)}`);
    if (dryRun) continue;
    if (isWindows) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    else try { process.kill(pid, "SIGTERM"); } catch {}
  }
  for (const path of gone) if (now - registry[path] > registryKeepMs) delete registry[path];
  if (!dryRun) writeFileSync(registryFile, JSON.stringify(registry, null, 2));
  console.log(`orphan processes: ${orphans.length}\n`);
}

function deleteOldFiles(directory, now, maxAgeMs) {
  if (!existsSync(directory)) return 0;
  let removed = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) removed += deleteOldFiles(path, now, maxAgeMs);
    else if (now - statSync(path).mtimeMs > maxAgeMs) {
      if (!dryRun) rmSync(path, { force: true });
      removed += 1;
    }
  }
  return removed;
}

function cleanCaches(repoRoot, config) {
  const now = Date.now();
  for (const relative of config.cacheDirs) {
    const count = deleteOldFiles(resolve(repoRoot, relative), now, config.cacheMaxAgeDays * 24 * hourMs);
    console.log(`old files ${dryRun ? "to remove" : "removed"} from ${relative}: ${count}\n`);
  }
}

function acquireLock() {
  try {
    mkdirSync(stateDir, { recursive: true });
    if (existsSync(lockFile) && Date.now() - statSync(lockFile).mtimeMs > staleLockMs) unlinkSync(lockFile);
    closeSync(openSync(lockFile, "wx"));
    return true;
  } catch {
    return false;
  }
}

function runCleanup(repoRoot, force, keep) {
  const config = loadConfig(repoRoot);
  if (!force && !dryRun && existsSync(stampFile) && Date.now() - statSync(stampFile).mtimeMs < config.throttleMinutes * 60 * 1000) {
    return console.log(`ran less than ${config.throttleMinutes} min ago, skipped`);
  }
  if (!acquireLock()) return console.log("another cleanup is running, skipped");
  try {
    if (!dryRun) writeFileSync(stampFile, new Date().toISOString());
    console.log(`cleanup${dryRun ? " (dry run)" : ""} of ${repoRoot} started ${new Date().toISOString()}\n`);
    const base = defaultBranch(repoRoot);
    const steps = [
      () => cleanDocker(config),
      () => runRepoCommands(repoRoot, config),
      () => (base ? cleanMergedWorktrees(repoRoot, base, keep, config) : console.log("no origin default branch: worktrees skipped\n")),
      () => (base ? cleanMergedBranches(repoRoot, base, config) : console.log("no origin default branch: branches skipped\n")),
      () => killOrphanProcesses(repoRoot),
      () => cleanCaches(repoRoot, config),
    ];
    for (const step of steps) {
      try {
        step();
      } catch (error) {
        console.log(`step failed: ${error.message}\n`);
      }
    }
    console.log(`cleanup finished ${new Date().toISOString()}`);
  } finally {
    unlinkSync(lockFile);
  }
}

function repoRootOf(directory) {
  const result = spawnSync("git", ["-C", directory, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" });
  if (result.status !== 0) return null;
  return resolve(result.stdout.trim(), "..");
}

function handleHook() {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const command = String(input.tool_input?.command ?? "");
  const cwd = input.cwd ?? process.cwd();
  const repoRoot = repoRootOf(cwd);
  if (!repoRoot) return;
  const triggers = [...builtInTriggers, ...loadConfig(repoRoot).extraTriggers.map((source) => new RegExp(source))];
  if (!triggers.some((pattern) => pattern.test(command))) return;
  mkdirSync(stateDir, { recursive: true });
  const log = openSync(logFile, "w");
  spawn(process.execPath, [fileURLToPath(import.meta.url), "--run", repoRoot, "--keep", cwd], { detached: true, stdio: ["ignore", log, log], windowsHide: true }).unref();
  console.log(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext: `Post-push cleanup launched in the background (log: ${logFile}).`,
    },
  }));
}

const argValues = (flag) => process.argv.flatMap((value, index) => (process.argv[index - 1] === flag ? [value] : []));
const runIndex = process.argv.indexOf("--run");
if (runIndex !== -1) runCleanup(resolve(process.argv[runIndex + 1]), process.argv.includes("--force"), argValues("--keep"));
else handleHook();
