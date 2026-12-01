// The Claude Code side: reads the PostToolUse hook input of the session, decides whether the command
// was a push or merge, and starts the cleanup detached so the session never waits for it.
import { spawn } from "node:child_process";
import { openSync, readFileSync } from "node:fs";
import { loadConfig } from "./config.mjs";
import { repoRootOf } from "./git.mjs";
import { ensureStateDir, logFile } from "./state.mjs";

const builtInTriggers = [/\bgit(?:\s+-[Cc]\s+\S+)*\s+push\b(?![^\n;&|]*--dry-run)/, /\bgh\s+pr\s+merge\b/];

// Heredoc and here-string bodies are text (a commit message, a file), not commands.
const withoutHeredocs = (command) => command
  .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2\s*(?=\n|$)/g, "")
  .replace(/@(['"])\r?\n[\s\S]*?\r?\n\1@/g, "");

export function isTrigger(command, extraTriggers = []) {
  const commands = withoutHeredocs(command);
  return [...builtInTriggers, ...extraTriggers.map((source) => new RegExp(source))].some((pattern) => pattern.test(commands));
}

export function handleHookInput(entryScript) {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const command = String(input.tool_input?.command ?? "");
  const cwd = input.cwd ?? process.cwd();
  const repoRoot = repoRootOf(cwd);
  if (!repoRoot) return;
  const config = loadConfig(repoRoot);
  if (!isTrigger(command, config.extraTriggers)) return;
  ensureStateDir();
  const log = openSync(logFile, "w");
  spawn(process.execPath, [entryScript, "--run", repoRoot, "--keep", cwd], { detached: true, stdio: ["ignore", log, log], windowsHide: true }).unref();
  console.log(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext: `claude-cleaner-hook started a background cleanup (log: ${logFile}).${config.agentNote ? ` ${config.agentNote}` : ""}`,
    },
  }));
}
