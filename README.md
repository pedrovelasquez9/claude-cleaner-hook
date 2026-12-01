# claude-cleaner-hook

[Leer en español](README.es.md)

A [Claude Code](https://claude.com/claude-code) hook that cleans up after your agents.

Parallel agent sessions leave things behind: one worktree per task, a branch per PR, dev servers still
running from folders that no longer exist, caches that keep growing. When a `git push` or a `gh pr merge`
succeeds, this hook starts a background cleanup of what no longer holds work:

- **merged worktrees**, including the ones outside the repo folder and PRs that were squash-merged;
- **merged local branches**;
- **orphan processes**, meaning dev servers and test runners still running from a deleted worktree;
- **old cache files**, from the folders you choose;
- **docker leftovers**, if you turn them on.

It is plain Node with no dependencies. It runs on Windows, macOS and Linux and needs Node 18+ and git 2.38+.
It doesn't use `gh` or any web API. The only network call is a `git fetch`.

## Install

Clone it into your Claude Code hooks folder:

```sh
git clone https://github.com/pedrovelasquez9/claude-cleaner-hook ~/.claude/hooks/claude-cleaner-hook
```

Then register it in `~/.claude/settings.json`:

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Bash|PowerShell",
        "hooks": [{ "type": "command", "command": "node ~/.claude/hooks/claude-cleaner-hook/index.mjs" }]
      }
    ]
  }
}
```

Before you rely on it, you can preview what it would remove in a repo:

```sh
node ~/.claude/hooks/claude-cleaner-hook/index.mjs --run /path/to/repo --dry-run
```

To update it, run `git pull` in that folder.

## When it runs

- **Trigger:** a Bash or PowerShell tool call whose command contains `git push` or `gh pr merge`, plus any
  `extraTriggers` you add. These don't count:
  - `git push --dry-run`;
  - text inside a heredoc or a PowerShell here-string, such as a commit message that mentions "git push".
- **In the background:** the cleanup runs detached, so the session never waits for it. The hook adds one line
  for the agent with the path of the log, `<tmpdir>/claude-cleaner-hook.log`.
- **Limits:** at most once every `throttleMinutes` (default 20), and never two runs at the same time.
- **By hand:** `node index.mjs --run <repo> [--dry-run] [--force]`. `--force` skips the throttle.

## What it removes, in order

1. **Docker** (only with `"docker": true`):
   - stopped containers not created by compose;
   - unused images (`image prune -a`);
   - the build cache.

   It never touches volumes. On Windows, if Docker Desktop doesn't answer, it tries docker inside WSL.
2. **Repo commands:** runs your own `commands`, then `git worktree prune`.
3. **Worktrees** that pass every check in [When a worktree is kept](#when-a-worktree-is-kept).
4. **Local branches** that meet all three conditions:
   - they are contained in `origin/<default>`;
   - no worktree has them checked out;
   - their reflog shows no change for `idleHours`.
5. **Orphan processes:** any process whose command line names a worktree path that no longer exists. The
   cleaner remembers each worktree path it has seen for 7 days, so it still recognizes the path after the
   folder is gone.
6. **Caches:** files older than `cacheMaxAgeDays` in each folder of `cacheDirs`.

The steps are independent: if one fails, the cleaner logs it and goes on to the next.

## When a worktree is kept

A worktree stays if **any** of these is true:

| It is kept when… | Why |
|---|---|
| it is the main checkout, or the worktree where the push ran | you are working there |
| it is locked (`git worktree lock`) | an explicit "keep" |
| it had git activity in the last `idleHours` (default 12) | an agent may be between steps |
| `git status` shows changes, untracked files included | uncommitted work |
| its HEAD is not contained in `origin/<default>` | unmerged work |
| it holds an ignored `.env*` or `settings.local.json` | local secrets |
| a running process names its path in its command line | something is using it |

To decide whether a worktree's work is contained, the cleaner runs `git merge-tree --write-tree`. If merging
the worktree into the default branch would change nothing, the work is already there. That is why squash and
rebase merges count as merged.

Removal uses `git worktree remove` without `--force`. On Windows, some folders are too deep to delete because
of long paths in `node_modules`. The cleaner first empties those with `robocopy /MIR`, then deletes them.

It never touches docker volumes, compose containers, the main checkout, remote branches, or anything in
`~/.claude`.

## Config

The config is optional JSON. These files are merged in this order, and the later file wins:

1. `~/.claude/claude-cleaner-hook.json`, for all your repos;
2. that file's `repos` entry for the repo, keyed by the repo's absolute path, for settings you can't commit to it;
3. `<repo>/.claude/claude-cleaner-hook.json`, committed in one repo.

| Key | Default | Meaning |
|---|---|---|
| `idleHours` | `12` | hours a worktree or branch must go untouched before it can be removed |
| `throttleMinutes` | `20` | minimum minutes between two runs |
| `docker` | `false` | turns on step 1. It is off by default because `image prune -a` also deletes images you pulled on purpose |
| `cacheDirs` | `[]` | folders, relative to the repo root, whose old files are deleted |
| `cacheMaxAgeDays` | `7` | age in days after which a cache file is deleted |
| `extraTriggers` | `[]` | extra regexes, written as strings, that also start a run when the command matches |
| `skipWorktreeDirs` | `[]` | worktree folders to leave alone, for example ones another tool manages |
| `agentNote` | `""` | extra text added to the note the agent gets when a run starts, for example a reminder of your own cleanup routine |
| `commands` | `[]` | commands to run in the repo root, as `{ "run": [...], "dryRun": [...] }` argv arrays. A dry run uses `dryRun` |

An example user file. The `repos` entry is for a pnpm + turbo monorepo that merges through its own script:

```json
{
  "repos": {
    "/home/me/code/monorepo": {
      "docker": true,
      "cacheDirs": [".turbo/cache", ".playwright-mcp"],
      "extraTriggers": ["\\bmerge-train\\b.*--ready"],
      "skipWorktreeDirs": [".claude/worktrees"],
      "commands": [
        { "run": ["pnpm", "worktrees:prune", "--apply"], "dryRun": ["pnpm", "worktrees:prune"] }
      ]
    }
  }
}
```

The `CLAUDE_CLEANER_STATE_DIR` environment variable sets where the state files go instead of the OS temp
folder: the run stamp, the lock, the log and the list of known worktree paths.

## Layout

```
index.mjs           entry point: reads the arguments and runs the steps in order
src/session.mjs     the Claude Code side: hook input, trigger matching, detached launch
src/config.mjs      defaults and the two config files
src/state.mjs       stamp, lock, log and the worktree path registry
src/git.mjs         read-only git queries (default branch, containment, worktrees, activity)
src/docker.mjs      step 1
src/commands.mjs    step 2
src/worktrees.mjs   step 3
src/branches.mjs    step 4
src/processes.mjs   process listing and step 5
src/caches.mjs      step 6
src/platform.mjs    OS helpers: logged commands, path matching, folder removal
```

## Limits

- **Process detection on Windows.** Windows doesn't expose another process's working directory. A process
  counts as using a worktree only when the worktree's path appears in its command line. A process started
  from inside the folder with relative paths is missed. The other checks (recent activity, uncommitted
  changes, unmerged work) still protect that worktree.
- **The base branch comes from `origin`.** It is `origin/HEAD`, then `origin/main`, then `origin/master`. If
  none exists, the worktree and branch steps are skipped.
- **Triggers match text.** A quoted string that mentions `git push`, such as `git commit -m "git push"`, also
  starts a run. The run is throttled and removes only what a run after a real push would remove.

## Test

```sh
npm test
```

The test builds a throwaway repo with worktrees in every state:
- squash-merged;
- unmerged;
- with uncommitted changes;
- holding a `.env`;
- locked.

It checks what the cleaner keeps, what it removes, and which commands start a run.

## License

[MIT](LICENSE)
