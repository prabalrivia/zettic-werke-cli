/** Claude Code: a werke server in Claude Code's local scope for the folder,
 * whose header command (`zettic headers`) prints the folder's token when it connects. Claude Code
 * runs the command in the folder, and only after the folder's trust dialog was accepted. */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { Env } from "../credentials.js";
import { CliError } from "../errors.js";
import type { Runner } from "../run.js";

export interface Self {
  node: string;
  script: string;
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function claudeEntry(server: string, self: Self) {
  return {
    type: "http",
    url: `${server}/mcp`,
    headersHelper: `${shellQuote(self.node)} ${shellQuote(self.script)} headers`,
  };
}

export async function connectClaude(root: string, server: string, self: Self, run: Runner): Promise<"connected" | "missing"> {
  const removed = await run("claude", ["mcp", "remove", "--scope", "local", "werke"], { cwd: root });
  if (removed.missing) return "missing";
  const added = await run("claude", ["mcp", "add-json", "--scope", "local", "werke", JSON.stringify(claudeEntry(server, self))], { cwd: root });
  if (added.missing) return "missing";
  if (added.code !== 0) {
    throw new CliError(`Claude Code refused the werke server: ${(added.stderr || added.stdout).trim() || `exit ${added.code}`}`);
  }
  return "connected";
}

export async function disconnectClaude(root: string, run: Runner): Promise<"removed" | "none" | "missing"> {
  const out = await run("claude", ["mcp", "remove", "--scope", "local", "werke"], { cwd: root });
  if (out.missing) return "missing";
  return out.code === 0 ? "removed" : "none";
}

/** The folder's werke entry and trust in Claude Code's settings; null when they cannot be read. */
export function claudeState(root: string, env: Env): { entry: boolean; trusted: boolean } | null {
  const path = env.CLAUDE_CONFIG_DIR ? join(env.CLAUDE_CONFIG_DIR, ".claude.json") : join(env.HOME || homedir(), ".claude.json");
  if (!existsSync(path)) return null;
  try {
    const projects = JSON.parse(readFileSync(path, "utf8")).projects ?? {};
    let real = root;
    try {
      real = realpathSync(root);
    } catch {
      // a path that is not there (tests, a moved folder) is looked up as given
    }
    const project = projects[root] ?? projects[real] ?? {};
    return { entry: !!project.mcpServers?.werke, trusted: project.hasTrustDialogAccepted === true };
  } catch {
    return null;
  }
}
