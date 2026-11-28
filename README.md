# @zettic/werke

Set a project folder up for your Zettic werke. One command signs the folder in by code,
gives it its own MCP token, records which werke belong to it, and sets up the coding agent you
use there: Claude Code, Codex, or both. The token never goes into the folder.

```sh
npm i -g @zettic/werke     # or run any command with: npx @zettic/werke <command>
cd ~/code/my-project
zettic init
```

`zettic init` asks for the werke server every time; there is no default. The console's Coding
agents card shows the whole command with your server's address (`--server`). It then shows a
one-time code and an address. Open the address on any device, sign in to the console, check that
the code matches, untick any scopes you don't want, and approve. It also asks which coding agent
you use in the folder (`--agent claude`, `--agent codex`, or both), then the folder's tags. The
werke carrying any of those tags are this folder's werke.

## The skills

Each agent gets three short skills. They start a job and fetch its procedure from the werke
server (the `get_guide` tool), so the guides stay current and nothing long is copied into the
folder:

| Skill | When the agent uses it | Fetches |
|---|---|---|
| `werke-author` | Making, changing, testing or following a werk | `get_guide(guide='author')` |
| `werke-review` | Reviewing, auditing or improving the folder's werke | `get_guide(guide='review')` |
| `werke-apply-recommendation` | Applying, accepting or dismissing recommendations | `get_guide(guide='apply_recommendation')` |

Claude Code reads them from `.claude/skills/`, Codex from `.agents/skills/`. A folder set up by
0.1.0 had `zettic-werke` and `werke-apply`: `zettic sync` replaces them.

## Requirements

- Node.js 22 or newer, on macOS or Linux (WSL counts as Linux).
- For Claude Code: the `claude` command. Open Claude Code in the folder once and accept its trust
  dialog; only then does it run the header command that adds the folder's token.
- For Codex: trust the project in Codex. Codex reads a project's `.codex/config.toml` only in a
  trusted project.

## Commands

| Command | Does |
|---|---|
| `zettic init [--server URL] [--tags a,b] [--agent claude\|codex] [--no-skills]` | Signs the folder in by code, writes the folder file, sets up the coding agent picked (its skills and its connection), keeps them out of git, and syncs the werke list. `--agent` is repeatable (both: `--agent claude --agent codex`). `--tags` adds to the folder's tags. Without a terminal, `--server`, `--tags` and `--agent` are needed. |
| `zettic login [--new]` | Signs the folder in again; the new token replaces the old one. `--new` gives a copied folder its own id and token. |
| `zettic logout` | Revokes the folder's token, forgets it, and removes the agents' entries. The folder file stays. |
| `zettic status` | Shows the server, whether the token still works, the tags, the last sync, and the agents' state. |
| `zettic tags`, `zettic tags add <tag…> [--first]`, `zettic tags remove <tag…>` | Lists or changes the folder's tags, then syncs. |
| `zettic adopt <werk id> [--tag TAG]` | Adds one of the folder's tags to an existing werk, keeping its other tags. |
| `zettic sync` | Rewrites the werke list and refreshes the werke skills (replacing 0.1.0's). |
| `zettic connect [--agent claude\|codex] [--no-skills]` | Sets the folder's agents up again, for example after moving the folder. With `--agent`, changes them: a new agent gets its skills and connection, one left out loses them. |
| `zettic headers` | Run by Claude Code: prints the folder's `Authorization` header. |
| `zettic mcp` | Run by Codex: a local MCP bridge to the werke server, adding the folder's token. |
| `zettic --version`, `zettic --help` | Print the version or the help. |

## What is written where

| Where | What |
|---|---|
| `.zettic/werke.json` (in the folder) | The folder's id, its server, its tags, its coding agents, and the werke list (id, name, schedule, state, tags, last outcome) as of the last sync. No secret. |
| `.claude/skills/<skill>/SKILL.md` (Claude Code) | The three werke skills, from the server. |
| `.agents/skills/<skill>/SKILL.md` (Codex) | The same three skills, where Codex reads a project's skills. |
| `.codex/config.toml` (Codex; only its `[mcp_servers.werke]` table) | Starts `zettic mcp`. The rest of the file is kept. |
| `.git/info/exclude` | The lines above, so git ignores them. Nothing is committed and no tracked file changes. |
| Claude Code's local scope for the folder (`~/.claude.json`; Claude Code) | A `werke` HTTP server whose `headersHelper` runs `zettic headers`. |
| `~/.config/zettic/credentials.json` (mode 0600) | Each folder's token, by folder id. |
| `~/.config/zettic/update-check.json` | When the update check last ran. |

## Privacy

- The token is kept only in `~/.config/zettic/credentials.json`. Claude Code fetches it through
  `zettic headers` and Codex through `zettic mcp`, so no file in the project folder holds it.
- Each folder has its own token, named `<folder>-<machine>-<id>`. It is listed on the console's
  Coding agents card and can be revoked there alone; `zettic logout` revokes it too.
- A copied folder shares the original's token until `zettic login --new`.

## Updates

At most once a day, the CLI checks npm for a newer version. When one is out, it prints a single
line with the update command. It never updates itself. Set `ZETTIC_NO_UPDATE_CHECK=1` to turn
the check off. `zettic headers` and `zettic mcp` never print the notice.

## Development

```sh
npm ci
npm run lint    # type check
npm test        # vitest
npm run build   # dist/cli.js
node dist/cli.js --help
```

CI runs these on every push and pull request, on Linux and macOS.

## Releasing

1. Change `version` in `package.json` (and `package-lock.json`, with
   `npm version <x.y.z> --no-git-tag-version`) in a pull request, and merge it.
2. Tag the merge commit `v<x.y.z>` and push the tag. The release workflow checks that the tag
   matches the version, tests, builds and publishes to npm with provenance, through npm's trusted
   publishing (no publish token is stored).

## Licence

MIT. See [LICENSE](LICENSE).
