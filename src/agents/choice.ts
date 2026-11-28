/** The coding agents a folder is set up for: Claude Code and Codex, for now. `zettic init` asks
 * which (one or both), and only the chosen agents get their skills and connection. The choice is
 * kept in the folder file as `agents`. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Env } from "../credentials.js";
import { CliError } from "../errors.js";
import { claudeState } from "./claude.js";
import { codexPath, hasWerke } from "./codex.js";

export const AGENTS = ["claude", "codex"] as const;
export type Agent = (typeof AGENTS)[number];

export const AGENT_NAMES: Record<Agent, string> = { claude: "Claude Code", codex: "Codex" };

/** Where each agent reads a project's skills. */
export const SKILLS_DIR: Record<Agent, string> = {
  claude: join(".claude", "skills"),
  codex: join(".agents", "skills"),
};

function agentOf(raw: string): Agent | null {
  const word = raw.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (word === "claude" || word === "claudecode" || word === "1") return "claude";
  if (word === "codex" || word === "2") return "codex";
  return null;
}

/** `--agent` values (repeatable, or comma-separated): claude (or claude-code) and codex. */
export function parseAgents(values: string[]): Agent[] {
  const picked = new Set<Agent>();
  for (const raw of values.flatMap((v) => v.split(","))) {
    if (!raw.trim()) continue;
    const agent = agentOf(raw);
    if (!agent) throw new CliError(`Unknown coding agent '${raw.trim()}': use claude or codex.`);
    picked.add(agent);
  }
  return AGENTS.filter((a) => picked.has(a));
}

/** The answer to the question `zettic init` asks: 1, 2, both (1,2) or the agents' names. */
export function pickAgents(answer: string): Agent[] | null {
  const text = answer.trim().toLowerCase();
  if (!text) return null;
  if (text === "both" || text === "3") return [...AGENTS];
  try {
    const agents = parseAgents([text.replace(/\s+and\s+|\s+/g, ",")]);
    return agents.length ? agents : null;
  } catch {
    return null;
  }
}

export const AGENT_QUESTION = [
  "Which coding agent will you use in this folder?",
  `  1. ${AGENT_NAMES.claude}`,
  `  2. ${AGENT_NAMES.codex}`,
].join("\n");

/** The agents a folder from CLI 0.1.0 (no `agents` in its file) was set up for, from what it has. */
export function detectAgents(root: string, env: Env): Agent[] {
  const found: Agent[] = [];
  const claude = claudeState(root, env);
  if (claude?.entry || existsSync(join(root, SKILLS_DIR.claude, "werke-review"))) found.push("claude");
  const codex = codexPath(root);
  if ((existsSync(codex) && hasWerke(readFileSync(codex, "utf8"))) || existsSync(join(root, SKILLS_DIR.codex, "werke-review"))) {
    found.push("codex");
  }
  return found;
}

export function agentList(agents: readonly Agent[]): string {
  return agents.map((a) => AGENT_NAMES[a]).join(" and ");
}
