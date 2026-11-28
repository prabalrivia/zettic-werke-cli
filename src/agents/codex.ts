/** Codex: the folder's `.codex/config.toml` starts the bridge (`zettic mcp`), which
 * adds the folder's token. Only the `[mcp_servers.werke]` table and its subtables are written;
 * everything else in the file is kept. No `cwd` is written: Codex starts the server in its
 * session's folder and the bridge walks up to the folder file, so a moved folder keeps working. */
import { existsSync, readdirSync, readFileSync, rmdirSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { Env } from "../credentials.js";
import { writeAtomic } from "../fsutil.js";

export const CODEX_FILE = join(".codex", "config.toml");

function tomlString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\u0000-\u001f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)}"`;
}

export function codexBlock(node: string, script: string): string {
  return [
    "[mcp_servers.werke]",
    "# zettic: the werke MCP server, through this folder's token",
    `command = ${tomlString(node)}`,
    `args = [${tomlString(script)}, "mcp"]`,
    "",
  ].join("\n");
}

/** A table header's dotted key as plain parts (`[a."b".c]` → a, b, c); null for other lines. */
function headerKey(line: string): string[] | null {
  const match = /^\s*\[\[?\s*(.+?)\s*\]\]?\s*(#.*)?$/.exec(line);
  if (!match) return null;
  const parts: string[] = [];
  const re = /\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*(\.|$)/y;
  let rest = match[1];
  re.lastIndex = 0;
  while (rest.length) {
    const m = re.exec(rest);
    if (!m) return null;
    parts.push(m[1] ?? m[2] ?? m[3]);
    rest = rest.slice(m[0].length);
    re.lastIndex = 0;
  }
  return parts;
}

function isWerke(key: string[] | null): boolean {
  return !!key && key[0] === "mcp_servers" && key[1] === "werke";
}

/** The file without the werke table and its subtables. */
export function withoutWerke(text: string): string {
  const out: string[] = [];
  let skipping = false;
  let multiline: string | null = null;
  let comments: string[] = []; // comments at the end of a skipped table belong to the next one
  for (const line of text.split("\n")) {
    if (multiline) {
      if (!skipping) out.push(line);
      if ((line.split(multiline).length - 1) % 2 === 1) multiline = null;
      continue;
    }
    const key = headerKey(line);
    if (key) {
      if (skipping && !isWerke(key)) out.push(...comments.filter((c) => c.trim()));
      skipping = isWerke(key);
      comments = [];
    } else if (skipping) {
      comments = /^\s*(#.*)?$/.test(line) ? [...comments, line] : [];
    }
    if (!skipping) out.push(line);
    for (const quote of ['"""', "'''"]) {
      if ((line.split(quote).length - 1) % 2 === 1) multiline = quote;
    }
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

export function hasWerke(text: string): boolean {
  return withoutWerke(text) !== text.replace(/\n{3,}/g, "\n\n");
}

export function mergeCodex(text: string, block: string): string {
  const rest = withoutWerke(text).replace(/\s+$/, "");
  return rest ? `${rest}\n\n${block}` : block;
}

export function codexPath(root: string): string {
  return join(root, CODEX_FILE);
}

export function writeCodex(root: string, node: string, script: string): void {
  const path = codexPath(root);
  const text = existsSync(path) ? readFileSync(path, "utf8") : "";
  writeAtomic(path, mergeCodex(text, codexBlock(node, script)));
}

/** Removes the werke table; a file left empty goes, and `.codex/` with it when empty. */
export function removeCodex(root: string): boolean {
  const path = codexPath(root);
  if (!existsSync(path)) return false;
  const text = readFileSync(path, "utf8");
  if (!hasWerke(text)) return false;
  const rest = withoutWerke(text).replace(/\s+$/, "");
  if (rest) {
    writeAtomic(path, `${rest}\n`);
  } else {
    unlinkSync(path);
    const dir = join(root, ".codex");
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  }
  return true;
}

/** Whether Codex trusts the project (Codex reads a project's config only then); null when
 * Codex's own config is not there. */
export function codexTrusted(root: string, env: Env): boolean | null {
  const path = join(env.CODEX_HOME || join(env.HOME || homedir(), ".codex"), "config.toml");
  if (!existsSync(path)) return null;
  let inProject = false;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const key = headerKey(line);
    if (key) {
      inProject = key.length === 2 && key[0] === "projects" && key[1] === root;
      continue;
    }
    if (inProject && /^\s*trust_level\s*=\s*["']trusted["']/.test(line)) return true;
  }
  return false;
}
