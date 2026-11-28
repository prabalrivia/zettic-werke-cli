/** The folder's werke: the werke list from list_werke, adopting a werk, and
 * the werke skills written for Claude Code. */
import { existsSync } from "node:fs";
import { join } from "node:path";

import { CliError } from "./errors.js";
import type { WerkItem } from "./folder.js";
import { writeAtomic } from "./fsutil.js";
import { isTracked } from "./git.js";
import type { Runner } from "./run.js";
import type { ServerClient } from "./server.js";
import { MAX_WERK_TAGS, normaliseTag } from "./tags.js";

export const SKILLS = ["zettic-werke", "werke-review", "werke-apply"] as const;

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

export function skillPath(name: string): string {
  return join(".claude", "skills", name, "SKILL.md");
}

/** Writes the werke skills from the server (``only``: just those already in the folder). A skill
 * git tracks is left alone. */
export async function writeSkills(
  client: ServerClient,
  token: string,
  root: string,
  run: Runner,
  opts: { only?: "present" } = {},
): Promise<{ written: string[]; skipped: string[]; missing: string[] }> {
  const out = { written: [] as string[], skipped: [] as string[], missing: [] as string[] };
  for (const name of SKILLS) {
    const rel = skillPath(name);
    if (opts.only === "present" && !existsSync(join(root, rel))) continue;
    if (await isTracked(root, rel, run)) {
      out.skipped.push(name);
      continue;
    }
    const body = await client.skill(token, name);
    if (body === null) {
      out.missing.push(name);
      continue;
    }
    writeAtomic(join(root, rel), body.endsWith("\n") ? body : `${body}\n`);
    out.written.push(name);
  }
  return out;
}
