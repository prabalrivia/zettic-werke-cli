/** Tags as the server keeps them: 1–24 lowercase letters, digits, spaces
 * and hyphens, trimmed, inner spaces collapsed. */
import { CliError } from "./errors.js";

const TAG = /^[a-z0-9 -]{1,24}$/;
export const MAX_WERK_TAGS = 10;

export function normaliseTag(raw: string): string {
  return raw.trim().toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

export function validateTag(raw: unknown): string {
  const tag = typeof raw === "string" ? normaliseTag(raw) : "";
  if (!TAG.test(tag)) {
    throw new CliError(`A tag is 1–24 letters, digits, spaces or hyphens: '${String(raw)}'.`);
  }
  return tag;
}

export function validateTags(list: unknown[]): string[] {
  const out: string[] = [];
  for (const raw of list) {
    const tag = validateTag(raw);
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
}

/** Tags given on the command line, each argument possibly a comma-separated list. */
export function splitTags(args: string[]): string[] {
  return args.flatMap((a) => a.split(",")).map((t) => t.trim()).filter(Boolean);
}
