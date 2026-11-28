/** The update notice: at most one registry check a day, a one-line notice, never
 * an update, off with ZETTIC_NO_UPDATE_CHECK=1, and never holding a command up. */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { configDir, type Env } from "./credentials.js";
import { writeAtomic } from "./fsutil.js";

const DAY_MS = 24 * 3600_000;
export const REGISTRY = "https://registry.npmjs.org/@zettic%2Fwerke/latest";

function parts(version: string): number[] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Whether ``a`` is a newer release than ``b`` (pre-releases never count). */
export function newer(a: string, b: string): boolean {
  const x = parts(a);
  const y = parts(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] > y[i];
  }
  return false;
}

function notice(latest: string | null, version: string): string | null {
  return latest && newer(latest, version)
    ? `A newer zettic is out: ${latest} (you have ${version}). Update with: npm i -g @zettic/werke@latest`
    : null;
}

export interface UpdateCheck {
  /** The notice if the check has already finished; never waits for it. */
  settled(): Promise<string | null>;
  /** Abandons an unfinished check so the process can end. */
  stop(): void;
}

export function startUpdateCheck(opts: { env: Env; version: string; fetch?: typeof fetch; now?: () => number }): UpdateCheck {
  const none: UpdateCheck = { settled: async () => null, stop: () => {} };
  if (opts.env.ZETTIC_NO_UPDATE_CHECK === "1") return none;
  const now = opts.now ?? Date.now;
  const path = join(configDir(opts.env), "update-check.json");
  let cached: { checked_at?: number; latest?: string } = {};
  try {
    if (existsSync(path)) cached = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    cached = {};
  }
  if (typeof cached.checked_at === "number" && now() - cached.checked_at < DAY_MS) {
    const text = notice(cached.latest ?? null, opts.version);
    return { settled: async () => text, stop: () => {} };
  }
  const abort = new AbortController();
  let result: string | null | undefined;
  const send = opts.fetch ?? fetch;
  send(opts.env.ZETTIC_REGISTRY || REGISTRY, { signal: abort.signal, headers: { accept: "application/json" } })
    .then(async (res) => {
      const latest = res.ok ? String(((await res.json()) as { version?: unknown }).version ?? "") : "";
      writeAtomic(path, `${JSON.stringify({ checked_at: now(), latest })}\n`, { mode: 0o600, dirMode: 0o700 });
      result = notice(latest, opts.version);
    })
    .catch(() => {
      result = null;
    });
  return {
    settled: async () => result ?? null,
    stop: () => abort.abort(),
  };
}
