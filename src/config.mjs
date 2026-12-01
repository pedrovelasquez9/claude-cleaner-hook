// Settings, merged in this order: built-in defaults, ~/.claude/claude-cleaner-hook.json, that file's
// `repos` entry for this repo, and <repo>/.claude/claude-cleaner-hook.json.
import { homedir } from "node:os";
import { join } from "node:path";
import { normalizePath, readJson } from "./platform.mjs";

const configFile = "claude-cleaner-hook.json";

export const defaults = Object.freeze({
  idleHours: 12,
  throttleMinutes: 20,
  docker: false,
  cacheDirs: [],
  cacheMaxAgeDays: 7,
  extraTriggers: [],
  skipWorktreeDirs: [],
  commands: [],
  agentNote: "",
});

// Per-repo settings kept in the user file, for repos where committing a config file is not an option.
function userRepoEntry(repos, repoRoot) {
  const key = Object.keys(repos ?? {}).find((path) => normalizePath(path) === normalizePath(repoRoot));
  return key ? repos[key] : {};
}

export function loadConfig(repoRoot) {
  const { repos, ...user } = readJson(join(homedir(), ".claude", configFile));
  return {
    ...defaults,
    ...user,
    ...(repoRoot ? userRepoEntry(repos, repoRoot) : {}),
    ...(repoRoot ? readJson(join(repoRoot, ".claude", configFile)) : {}),
  };
}
