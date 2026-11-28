/** What a command runs with; tests give their own. */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import type { Readable, Writable } from "node:stream";

import type { Self } from "./agents/claude.js";
import type { Env } from "./credentials.js";
import { type Prompter, terminalPrompter } from "./prompt.js";
import { execRunner, type Runner } from "./run.js";

export interface Ctx {
  cwd: string;
  env: Env;
  out(line: string): void;
  err(line: string): void;
  prompter: Prompter;
  fetch: typeof fetch;
  run: Runner;
  sleep(ms: number): Promise<void>;
  openUrl(url: string): Promise<boolean>;
  hostname(): string;
  /** This program, by absolute paths, for the agents' header command and bridge. */
  self: Self;
  version: string;
  now(): Date;
  stdin: Readable;
  stdout: Writable;
}

export function packageVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  return String(pkg.version);
}

/** The browser, when this machine has one to show (not over SSH, not without a display). */
async function openUrl(url: string): Promise<boolean> {
  let cmd: string | null = null;
  if (process.platform === "darwin" && !process.env.SSH_CONNECTION) cmd = "open";
  else if (process.platform === "linux" && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) cmd = "xdg-open";
  if (!cmd) return false;
  const program = cmd;
  return new Promise((resolve) => {
    const child = spawn(program, [url], { stdio: "ignore", detached: true });
    child.on("error", () => resolve(false));
    child.on("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
}

export function realCtx(script: string): Ctx {
  return {
    cwd: process.cwd(),
    env: process.env,
    out: (line) => void process.stdout.write(`${line}\n`),
    err: (line) => void process.stderr.write(`${line}\n`),
    prompter: terminalPrompter(),
    fetch: globalThis.fetch,
    run: execRunner,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    openUrl,
    hostname,
    self: { node: process.execPath, script },
    version: packageVersion(),
    now: () => new Date(),
    stdin: process.stdin,
    stdout: process.stdout,
  };
}
