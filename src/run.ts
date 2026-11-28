/** Running another program (git, claude) without a shell; injectable for tests. */
import { execFile } from "node:child_process";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  /** The program is not installed. */
  missing?: boolean;
}

export type Runner = (cmd: string, args: string[], opts: { cwd: string; input?: string }) => Promise<RunResult>;

export const execRunner: Runner = (cmd, args, opts) =>
  new Promise((resolve) => {
    const child = execFile(cmd, args, { cwd: opts.cwd, encoding: "utf8", timeout: 60_000, maxBuffer: 8 << 20 }, (error, stdout, stderr) => {
      const err = error as (NodeJS.ErrnoException & { code?: string | number }) | null;
      if (err && err.code === "ENOENT") {
        resolve({ code: -1, stdout: "", stderr: "", missing: true });
        return;
      }
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      resolve({ code, stdout: stdout ?? "", stderr: stderr ?? "" });
    });
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
