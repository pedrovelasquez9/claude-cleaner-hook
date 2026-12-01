// Lists running processes and stops the ones left running from a worktree folder that no longer exists.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { listWorktrees } from "./git.mjs";
import { hourMs, isWindows, mentionsPath } from "./platform.mjs";
import { readRegistry, writeRegistry } from "./state.mjs";

const registryKeepMs = 7 * 24 * hourMs;

// Windows hides another process's cwd, so a process is identified by the paths in its command line.
export function listProcesses() {
  const result = isWindows
    ? spawnSync("powershell.exe", ["-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId)`t$($_.CommandLine)\" }"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    : spawnSync("ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return (result.stdout ?? "").split("\n").map((line) => line.trim().match(/^(\d+)\s+(.*)$/)).filter(Boolean)
    .map(([, pid, command]) => ({ pid: Number(pid), command })).filter(({ pid }) => pid !== process.pid);
}

function stop(pid) {
  if (isWindows) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  else try { process.kill(pid, "SIGTERM"); } catch {}
}

// Worktree paths are remembered between runs, so a process started in one is still recognised
// after its folder is gone.
export function killOrphanProcesses({ repoRoot, dryRun }) {
  const now = Date.now();
  const registry = readRegistry();
  for (const { path } of listWorktrees(repoRoot)) registry[path] = now;
  const gone = Object.keys(registry).filter((path) => !existsSync(path));
  const orphans = gone.length ? listProcesses().filter(({ command }) => gone.some((path) => mentionsPath(command, path))) : [];
  for (const { pid, command } of orphans) {
    console.log(`orphan process ${dryRun ? "would be stopped" : "stopped"} · ${pid} · ${command.slice(0, 160)}`);
    if (!dryRun) stop(pid);
  }
  for (const path of gone) if (now - registry[path] > registryKeepMs) delete registry[path];
  if (!dryRun) writeRegistry(registry);
  console.log(`orphan processes: ${orphans.length}\n`);
}
