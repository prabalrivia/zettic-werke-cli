/** Writing a file whole: a temporary file beside it, then a rename. */
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";

export function writeAtomic(path: string, text: string, opts: { mode?: number; dirMode?: number } = {}): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, ...(opts.dirMode ? { mode: opts.dirMode } : {}) });
  if (opts.dirMode) chmodSync(dir, opts.dirMode);
  const temp = join(dir, `.${randomBytes(6).toString("hex")}.tmp`);
  writeFileSync(temp, text, { mode: opts.mode ?? 0o644 });
  if (opts.mode) chmodSync(temp, opts.mode);
  renameSync(temp, path);
}
