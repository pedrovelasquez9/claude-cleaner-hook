// Deletes local branches already in the default branch, checked out nowhere and idle.
import { branchLastMovedMs, git, isContainedIn, listWorktrees } from "./git.mjs";
import { hourMs } from "./platform.mjs";

export function cleanMergedBranches({ repoRoot, base, config, dryRun }) {
  const checkedOut = new Set(listWorktrees(repoRoot).map(({ branch }) => branch).filter(Boolean));
  const defaultName = base.replace(/^origin\//, "");
  const branches = git(["for-each-ref", "refs/heads", "--format=%(refname:short)"], repoRoot).out.split("\n").filter(Boolean);
  let deleted = 0;
  for (const branch of branches) {
    if (branch === defaultName || checkedOut.has(branch)) continue;
    if (Date.now() - branchLastMovedMs(repoRoot, branch) < config.idleHours * hourMs) continue;
    if (!isContainedIn(repoRoot, base, branch)) continue;
    if (dryRun || git(["branch", "-D", branch], repoRoot).ok) {
      console.log(`branch ${dryRun ? "would go" : "deleted"} · ${branch}`);
      deleted += 1;
    }
  }
  console.log(`branches in ${base}: ${deleted}\n`);
}
