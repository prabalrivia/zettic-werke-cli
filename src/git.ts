/** Keeping the folder's private files out of git: lines in the repository's local
 * exclude file, so nothing is committed and no tracked file changes. */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";

import { writeAtomic } from "./fsutil.js";
import type { Runner } from "./run.js";

export const EXCLUDE_MARK = "# zettic: the folder's private files";

interface Repo {
  top: string;
  exclude: string;
}

async function repo(root: string, run: Runner): Promise<Repo | null> {
  const top = await run("git", ["rev-parse", "--show-toplevel"], { cwd: root });
  if (top.code !== 0) return null;
  const path = await run("git", ["rev-parse", "--git-path", "info/exclude"], { cwd: root });
  if (path.code !== 0) return null;
  const exclude = path.stdout.trim();
  return { top: top.stdout.trim(), exclude: isAbsolute(exclude) ? exclude : join(root, exclude) };
}

function anchored(top: string, root: string, path: string): string {
  const from = relative(realpathSync(top), realpathSync(root)).split(sep).join("/");
  return `/${from ? `${from}/` : ""}${path}`;
}

/** Adds each of ``paths`` (relative to ``root``, a trailing "/" for a folder) once. Null outside
 * git. */
export async function addExcludes(root: string, paths: string[], run: Runner): Promise<{ file: string; added: string[] } | null> {
  const found = await repo(root, run);
  if (!found) return null;
  const text = existsSync(found.exclude) ? readFileSync(found.exclude, "utf8") : "";
  const lines = new Set(text.split("\n").map((l) => l.trim()));
  const added = paths.map((p) => anchored(found.top, root, p)).filter((p) => !lines.has(p));
  if (added.length) {
    let out = text;
    if (out && !out.endsWith("\n")) out += "\n";
    if (!lines.has(EXCLUDE_MARK)) out += `${EXCLUDE_MARK}\n`;
    out += `${added.join("\n")}\n`;
    writeAtomic(found.exclude, out);
  }
  return { file: found.exclude, added };
}

/** Whether git tracks ``path`` (relative to ``root``); false outside git. */
export async function isTracked(root: string, path: string, run: Runner): Promise<boolean> {
  const out = await run("git", ["ls-files", "--error-unmatch", "--", path], { cwd: root });
  return out.code === 0;
}
