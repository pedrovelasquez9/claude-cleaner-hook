# claude-post-push-cleanup

A [Claude Code](https://claude.com/claude-code) hook that tidies up after your agents. When a `git push` or a
`gh pr merge` succeeds, it starts a background cleanup of what parallel agent sessions leave behind:

- **merged worktrees**, the sibling folders included, even when they were squash-merged;
- **merged local branches**;
- **orphan processes**, meaning dev servers and test runners still running from a worktree that was deleted;
- **old cache files**, from the folders you list;
- **docker leftovers**, opt-in.

It is a single Node file with no dependencies. It runs on Windows, macOS and Linux and needs Node 18+ and
git 2.38+. It does not use `gh`.

## What it never deletes

A worktree is removed only when all of these are true:

| Check | Why |
|---|---|
| It is not the main checkout, nor the worktree where the push ran | you are using them |
| It is not locked (`git worktree lock`) | an explicit "keep" |
| It has had no git activity for `idleHours` (default 12) | an agent may be between steps |
| `git status` is clean, untracked files included | uncommitted work |
| Its HEAD is contained in `origin/<default>` | unmerged work. The check is `git merge-tree --write-tree`, so squash and rebase merges count |
| It holds no ignored `.env*` or `settings.local.json` | local secrets |
| No running process names its path in its command line | a dev server or test runner is using it |

`git worktree remove` runs without `--force`. If Windows leaves the folder behind because of long paths
(deep `node_modules`), the folder is emptied with `robocopy /MIR` and then deleted.

A local branch is deleted only when it is contained in `origin/<default>`, checked out in no worktree, and
its reflog shows no move for `idleHours`.

The hook never touches docker volumes, docker compose containers, the main checkout, remote branches, or
anything in `~/.claude`.

## Install

1. Copy `post-push-cleanup.mjs` to `~/.claude/hooks/`.
2. Add it to `~/.claude/settings.json`:

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Bash|PowerShell",
        "hooks": [{ "type": "command", "command": "node ~/.claude/hooks/post-push-cleanup.mjs" }]
      }
    ]
  }
}
```

Before installing it, preview what it would remove in a repo:

```sh
node ~/.claude/hooks/post-push-cleanup.mjs --run /path/to/repo --dry-run
```

## When it runs

- After each Bash or PowerShell tool call whose command matches `git push` or `gh pr merge`. A push with
  `--dry-run` does not trigger it.
- At most once every `throttleMinutes` (default 20), and never two runs at once.
- Detached, so the session does not wait. The log is written to `<tmpdir>/claude-post-push-cleanup.log`.
- By hand with `--run <repo> [--force] [--dry-run]`. `--force` skips the throttle.

## Steps, in order

1. **docker** (only with `"docker": true`): removes stopped containers that are not from compose, all unused
   images (`image prune -a`) and the build cache. On Windows it falls back to docker inside WSL.
2. **repo commands**: runs your own `commands`, then `git worktree prune`.
3. **worktrees**: removes the ones that pass the table above.
4. **branches**: deletes merged, idle local branches.
5. **orphan processes**: stops processes whose command line names a worktree path that no longer exists.
   Paths are remembered for 7 days in `<tmpdir>/claude-post-push-cleanup.worktrees.json`.
6. **caches**: deletes files older than `cacheMaxAgeDays` from `cacheDirs`.

## Config

Config is optional JSON. These files are merged in order, so a later one overrides an earlier one:

1. `~/.claude/post-push-cleanup.json`
2. `<repo>/.claude/post-push-cleanup.json`

```json
{
  "idleHours": 12,
  "throttleMinutes": 20,
  "docker": false,
  "cacheDirs": [".turbo/cache", ".playwright-mcp"],
  "cacheMaxAgeDays": 7,
  "extraTriggers": ["\\bmerge-train\\b.*--ready"],
  "skipWorktreeDirs": [".claude/worktrees"],
  "commands": [
    { "run": ["pnpm", "worktrees:prune", "--apply"], "dryRun": ["pnpm", "worktrees:prune"] }
  ]
}
```

| Key | Meaning |
|---|---|
| `idleHours` | how long a worktree or branch must sit untouched before it can go |
| `throttleMinutes` | the minimum gap between two runs |
| `docker` | enables step 1. Off by default because `image prune -a` also removes images you pulled on purpose |
| `cacheDirs` | folders, relative to the repo root, whose old files are deleted |
| `extraTriggers` | regex sources tested against the command, on top of `git push` and `gh pr merge` |
| `skipWorktreeDirs` | worktree folders left alone, for example when your own tool manages them |
| `commands` | argv arrays run in the repo root. `run` is used normally and `dryRun` in a dry run |

## Limits

- **Process detection on Windows.** Windows does not expose another process's working directory, so a
  process counts as running in a worktree only when its command line contains the worktree path. A process
  started with a relative path from inside the folder is not detected. The other checks still apply to it.
- **Default branch.** The base branch is `origin/HEAD`, falling back to `origin/main` and then
  `origin/master`. If none of them exists, the worktree and branch steps are skipped.

## Test

```sh
node test/selftest.mjs
```

The test builds a throwaway repo with worktrees in every state (squash-merged, unmerged, dirty, holding a
`.env`, locked) and checks what the cleanup keeps and what it removes.

## License

MIT
