// Deletes files older than cacheMaxAgeDays from the folders listed in cacheDirs.
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { hourMs } from "./platform.mjs";

function deleteOldFiles(directory, cutoffMs, dryRun) {
  if (!existsSync(directory)) return 0;
  let removed = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) removed += deleteOldFiles(path, cutoffMs, dryRun);
    else if (statSync(path).mtimeMs < cutoffMs) {
      if (!dryRun) rmSync(path, { force: true });
      removed += 1;
    }
  }
  return removed;
}

export function cleanCaches({ repoRoot, config, dryRun }) {
  const cutoffMs = Date.now() - config.cacheMaxAgeDays * 24 * hourMs;
  for (const relative of config.cacheDirs) {
    const count = deleteOldFiles(resolve(repoRoot, relative), cutoffMs, dryRun);
    console.log(`old files ${dryRun ? "to remove" : "removed"} from ${relative}: ${count}\n`);
  }
}
