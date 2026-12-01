// Settings: built-in defaults, then ~/.claude/claude-cleaner-hook.json, then <repo>/.claude/claude-cleaner-hook.json.
import { homedir } from "node:os";
import { join } from "node:path";
import { readJson } from "./platform.mjs";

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
});

export function loadConfig(repoRoot) {
  return {
    ...defaults,
    ...readJson(join(homedir(), ".claude", configFile)),
    ...(repoRoot ? readJson(join(repoRoot, ".claude", configFile)) : {}),
  };
}
