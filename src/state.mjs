// What the cleaner keeps between runs, in one folder (the OS temp dir unless CLAUDE_CLEANER_STATE_DIR says
// otherwise): the last-run stamp, the run lock, the log and the registry of worktree paths seen.
import { closeSync, existsSync, mkdirSync, openSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hourMs, readJson } from "./platform.mjs";

const stateDir = process.env.CLAUDE_CLEANER_STATE_DIR ?? tmpdir();
const stampFile = join(stateDir, "claude-cleaner-hook.stamp");
const lockFile = join(stateDir, "claude-cleaner-hook.lock");
const registryFile = join(stateDir, "claude-cleaner-hook.worktrees.json");
const staleLockMs = 2 * hourMs;

export const logFile = join(stateDir, "claude-cleaner-hook.log");

export function ensureStateDir() {
  mkdirSync(stateDir, { recursive: true });
}

export function ranWithin(ms) {
  return existsSync(stampFile) && Date.now() - statSync(stampFile).mtimeMs < ms;
}

export function markRun() {
  writeFileSync(stampFile, new Date().toISOString());
}

export function acquireLock() {
  try {
    ensureStateDir();
    if (existsSync(lockFile) && Date.now() - statSync(lockFile).mtimeMs > staleLockMs) unlinkSync(lockFile);
    closeSync(openSync(lockFile, "wx"));
    return true;
  } catch {
    return false;
  }
}

export function releaseLock() {
  unlinkSync(lockFile);
}

export const readRegistry = () => readJson(registryFile);

export function writeRegistry(registry) {
  writeFileSync(registryFile, JSON.stringify(registry, null, 2));
}
