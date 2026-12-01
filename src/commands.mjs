// Runs the repo's own cleanup commands from the config, then drops worktree metadata git no longer needs.
import { git } from "./git.mjs";
import { runLogged } from "./platform.mjs";

export function runRepoCommands({ repoRoot, config, dryRun }) {
  for (const { run, dryRun: preview } of config.commands) {
    const argv = dryRun ? preview : run;
    if (argv?.length) runLogged(argv[0], argv.slice(1), repoRoot);
  }
  if (!dryRun) git(["worktree", "prune"], repoRoot);
}
