/** The folder's werke: the werke list from list_werke, adopting a werk, and the werke skills
 * written for the folder's coding agents. The skills are short launchers from the server; each
 * calls the werke server's get_guide, so no guide is copied into the folder. */
import { existsSync, readdirSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";

import { type Agent, SKILLS_DIR } from "./agents/choice.js";
import { CliError } from "./errors.js";
import type { WerkItem } from "./folder.js";
import { writeAtomic } from "./fsutil.js";
import { isTracked } from "./git.js";
import type { Runner } from "./run.js";
import type { ServerClient } from "./server.js";
import { MAX_WERK_TAGS, normaliseTag } from "./tags.js";

export const SKILLS = ["werke-author", "werke-review", "werke-apply-recommendation"] as const;
export type Skill = (typeof SKILLS)[number];
/** CLI 0.1.0's skill names, and the launcher that replaces each (`zettic sync` swaps them). */
export const LEGACY_SKILLS: Record<string, Skill> = {
  "zettic-werke": "werke-author",
  "werke-apply": "werke-apply-recommendation",
};

type Werk = Record<string, unknown> & { tags?: unknown; last_result?: { outcome?: unknown } | null };

function text(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function werkeOf(answer: unknown): Werk[] {
  const list = (answer as { werke?: unknown })?.werke;
  return Array.isArray(list) ? (list as Werk[]) : [];
}

function tagsOf(werk: Werk): string[] {
  return Array.isArray(werk.tags) ? werk.tags.filter((t): t is string => typeof t === "string").map(normaliseTag) : [];
}

/** Every tag the user's werke carry, sorted. */
export function tagsInUse(answer: unknown): string[] {
  return [...new Set(werkeOf(answer).flatMap(tagsOf))].sort();
}

/** The werke carrying any of ``tags``, as werke list items. */
export function folderItems(answer: unknown, tags: string[]): WerkItem[] {
  const werke = werkeOf(answer);
  if (werke.length && !werke.some((w) => Array.isArray(w.tags))) {
    throw new CliError("This server's list_werke gives no tags yet (the server needs an update): the werke list was not changed.");
  }
  return werke
    .filter((w) => tagsOf(w).some((t) => tags.includes(t)))
    .map((w) => ({
      id: String(w.id),
      name: text(w.name) ?? String(w.id),
      schedule: text(w.schedule),
      state: text(w.state) ?? (w.enabled === false ? "paused" : null),
      tags: tagsOf(w),
      last_outcome: text(w.last_result?.outcome) ?? text(w.last_status),
    }));
}

export async function listWerke(client: ServerClient, token: string): Promise<unknown> {
  return client.callTool(token, "list_werke", {});
}

/** Adds ``tag`` to a werk, keeping its other tags. */
export async function adoptWerk(client: ServerClient, token: string, werkId: string, tag: string): Promise<"added" | "already"> {
  const werk = (await client.callTool(token, "get_werk", { werk_id: werkId })) as Werk;
  const tags = Array.isArray(werk.tags) ? werk.tags.filter((t): t is string => typeof t === "string") : [];
  if (tags.map(normaliseTag).includes(tag)) return "already";
  if (tags.length >= MAX_WERK_TAGS) {
    throw new CliError(`The werk ${werkId} already carries ${MAX_WERK_TAGS} tags, the most a werk can have: remove one in the console first.`);
  }
  await client.callTool(token, "set_tags", { werk_id: werkId, tags: [...tags, tag] });
  return "added";
}

export function skillPath(agent: Agent, name: string): string {
  return join(SKILLS_DIR[agent], name, "SKILL.md");
}

/** The git-exclude lines for an agent's skills. */
export function skillExcludes(agent: Agent): string[] {
  return SKILLS.map((name) => `${SKILLS_DIR[agent].split("\\").join("/")}/${name}/`);
}

/** Whether the file at ``rel`` is a skill this CLI wrote: its front matter names ``name``. */
function ours(root: string, rel: string, name: string): boolean {
  const path = join(root, rel);
  if (!existsSync(path)) return false;
  const front = readFileSync(path, "utf8").split("---", 3)[1] ?? "";
  return new RegExp(`^name: ${name}$`, "m").test(front);
}

function removeSkillFile(root: string, rel: string): void {
  unlinkSync(join(root, rel));
  const dir = dirname(join(root, rel));
  if (readdirSync(dir).length === 0) rmdirSync(dir);
}

export interface SkillsDone {
  written: string[]; // paths, relative to the folder
  skipped: string[]; // tracked by git, left alone
  missing: string[]; // skill names the server does not offer
  replaced: string[]; // "<old> -> <new>" (a CLI 0.1.0 skill)
}

/** Writes the launcher skills from the server for each of ``agents`` (``only: "present"``: just
 * those already in the folder, or replacing a CLI 0.1.0 skill). A skill git tracks is left
 * alone; an old one is removed only once its successor is written. */
export async function writeSkills(
  client: ServerClient,
  token: string,
  root: string,
  run: Runner,
  agents: readonly Agent[],
  opts: { only?: "present" } = {},
): Promise<SkillsDone> {
  const out: SkillsDone = { written: [], skipped: [], missing: [], replaced: [] };
  const bodies = new Map<string, string | null>();
  const body = async (name: string) => {
    if (!bodies.has(name)) bodies.set(name, await client.skill(token, name));
    return bodies.get(name)!;
  };
  for (const agent of agents) {
    const legacy: [string, Skill][] = [];
    for (const [old, now] of Object.entries(LEGACY_SKILLS)) {
      const rel = skillPath(agent, old);
      if (ours(root, rel, old) && !(await isTracked(root, rel, run))) legacy.push([old, now]);
    }
    for (const name of SKILLS) {
      const rel = skillPath(agent, name);
      const replacing = legacy.filter(([, now]) => now === name);
      if (opts.only === "present" && !existsSync(join(root, rel)) && !replacing.length) continue;
      if (await isTracked(root, rel, run)) {
        out.skipped.push(rel);
        continue;
      }
      const text = await body(name);
      if (text === null) {
        if (!out.missing.includes(name)) out.missing.push(name);
        continue;
      }
      writeAtomic(join(root, rel), text.endsWith("\n") ? text : `${text}\n`);
      out.written.push(rel);
      for (const [old] of replacing) {
        removeSkillFile(root, skillPath(agent, old));
        out.replaced.push(`${join(SKILLS_DIR[agent], old)} -> ${name}`);
      }
    }
  }
  return out;
}

/** Removes the skills this CLI wrote for ``agent`` (an agent no longer chosen); a skill git
 * tracks, or one another tool wrote, stays. */
export async function removeSkills(root: string, run: Runner, agent: Agent): Promise<string[]> {
  const removed: string[] = [];
  for (const name of [...SKILLS, ...Object.keys(LEGACY_SKILLS)]) {
    const rel = skillPath(agent, name);
    if (ours(root, rel, name) && !(await isTracked(root, rel, run))) {
      removeSkillFile(root, rel);
      removed.push(rel);
    }
  }
  return removed;
}
