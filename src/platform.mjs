// OS-level helpers shared by every step: running commands, comparing paths, deleting folders.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const isWindows = process.platform === "win32";
export const hourMs = 60 * 60 * 1000;

// Runs a command and logs its exit code with the tail of its output.
export function runLogged(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", shell: isWindows, timeout: 30 * 60 * 1000 });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  console.log(`$ ${command} ${args.join(" ")}  → exit ${result.status}\n${output.split("\n").slice(-15).join("\n")}\n`);
  return result.status === 0;
}

export function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

export const normalizePath = (path) => (isWindows ? path.replaceAll("\\", "/").toLowerCase() : path).replace(/\/+$/, "");

// True when `text` names `path` as a whole path segment (so /repo-2 does not match /repo).
export function mentionsPath(text, path) {
  const haystack = normalizePath(text);
  const needle = normalizePath(path);
  for (let index = haystack.indexOf(needle); index !== -1; index = haystack.indexOf(needle, index + 1)) {
    const next = haystack[index + needle.length];
    if (next === undefined || /[/"'\s]/.test(next)) return true;
  }
  return false;
}

export function removeDirectory(path) {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  } catch {}
  if (existsSync(path) && isWindows) {
    // Windows long paths (deep node_modules) defeat rmSync; mirroring an empty folder over them does not.
    const empty = mkdtempSync(join(tmpdir(), "claude-cleaner-empty-"));
    spawnSync("robocopy", [empty, path, "/MIR", "/NFL", "/NDL", "/NJH", "/NJS", "/NP"], { stdio: "ignore" });
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
    rmSync(empty, { recursive: true, force: true });
  }
  return !existsSync(path);
}
