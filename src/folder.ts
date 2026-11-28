/** The folder file `.zettic/werke.json`: the folder's id, server, tags and werke
 * list. It never holds a secret. The older form `{"tag": "<tag>"}` is read as one tag. */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { AGENTS, type Agent } from "./agents/choice.js";
import { CliError } from "./errors.js";
import { writeAtomic } from "./fsutil.js";
import { validateTag } from "./tags.js";

export const FOLDER_DIR = ".zettic";
export const FOLDER_FILE = "werke.json";

export interface WerkItem {
  id: string;
  name: string;
  schedule: string | null;
  state: string | null;
  tags: string[];
  last_outcome: string | null;
}

export interface FolderFile {
  version: 2;
  id?: string;
  server?: string;
  tags: string[];
  /** The coding agents the folder is set up for; absent in a CLI 0.1.0 folder. */
  agents?: Agent[];
  werke: { synced_at: string | null; items: WerkItem[] };
}

export function folderFilePath(root: string): string {
  return join(root, FOLDER_DIR, FOLDER_FILE);
}

export function newFolderId(): string {
  return `f_${randomBytes(8).toString("hex")}`;
}

/** The nearest folder at or above ``start`` that has a folder file. */
export function findFolder(start: string): string | null {
  let dir = start;
  for (;;) {
    if (existsSync(folderFilePath(dir))) return dir;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

const where = `${FOLDER_DIR}/${FOLDER_FILE}`;

function bad(problem: string): CliError {
  return new CliError(`${where}: ${problem}. Fix the file or remove it and run \`zettic init\`.`);
}

function str(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function item(raw: unknown): WerkItem {
  const w = (raw ?? {}) as Record<string, unknown>;
  if (!str(w.id)) throw bad("every werke item needs an id");
  return {
    id: String(w.id),
    name: str(w.name) ?? String(w.id),
    schedule: str(w.schedule),
    state: str(w.state),
    tags: Array.isArray(w.tags) ? w.tags.filter((t): t is string => typeof t === "string") : [],
    last_outcome: str(w.last_outcome),
  };
}

export function parseFolderFile(text: string): FolderFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw bad("it is not valid JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw bad("it must be a JSON object");
  const data = raw as Record<string, unknown>;
  let tags: string[];
  try {
    if (data.tags !== undefined) {
      if (!Array.isArray(data.tags)) throw bad("tags must be a list of tags");
      tags = [...new Set(data.tags.map((t) => validateTag(t)))];
    } else if (data.tag !== undefined) {
      tags = [validateTag(data.tag)]; // the older one-tag form
    } else {
      tags = [];
    }
  } catch (error) {
    if (error instanceof CliError && !error.message.startsWith(where)) throw bad(error.message.replace(/\.$/, ""));
    throw error;
  }
  const werke = (data.werke ?? {}) as Record<string, unknown>;
  const items = Array.isArray(werke.items) ? werke.items.map(item) : [];
  const out: FolderFile = { version: 2, tags, werke: { synced_at: str(werke.synced_at), items } };
  if (data.agents !== undefined) {
    if (!Array.isArray(data.agents) || data.agents.some((a) => !AGENTS.includes(a as Agent))) {
      throw bad(`agents must be a list of ${AGENTS.join(" and ")}`);
    }
    out.agents = AGENTS.filter((a) => (data.agents as unknown[]).includes(a));
  }
  if (str(data.id)) out.id = String(data.id);
  if (str(data.server)) out.server = String(data.server);
  return out;
}

export function readFolderFile(root: string): FolderFile | null {
  const path = folderFilePath(root);
  if (!existsSync(path)) return null;
  return parseFolderFile(readFileSync(path, "utf8"));
}

export function writeFolderFile(root: string, file: FolderFile): void {
  const ordered = {
    version: 2,
    ...(file.id ? { id: file.id } : {}),
    ...(file.server ? { server: file.server } : {}),
    tags: file.tags,
    ...(file.agents ? { agents: file.agents } : {}),
    werke: file.werke,
  };
  writeAtomic(folderFilePath(root), `${JSON.stringify(ordered, null, 2)}\n`);
}
