import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import type { Ctx } from "../src/context.js";
import type { Prompter } from "../src/prompt.js";
import { execRunner, type Runner, type RunResult } from "../src/run.js";

export function tempDir(prefix = "zettic-"): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export type Handler = (req: IncomingMessage, body: string, res: ServerResponse) => void | Promise<void>;

export interface FakeServer {
  url: string;
  requests: { method: string; path: string; headers: IncomingMessage["headers"]; body: string }[];
  close(): Promise<void>;
}

/** A local HTTP server answering from ``routes`` ("METHOD /path" → handler); 404 otherwise. */
export async function fakeServer(routes: Record<string, Handler>): Promise<FakeServer> {
  const requests: FakeServer["requests"] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", async () => {
      const path = (req.url ?? "/").split("?")[0];
      requests.push({ method: req.method ?? "GET", path, headers: req.headers, body });
      const handler = routes[`${req.method} ${path}`];
      if (!handler) {
        res.writeHead(404, { "content-type": "application/json" }).end('{"detail":"Not Found"}');
        return;
      }
      await handler(req, body, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

export function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
}

/** A JSON-RPC answer carrying a tool result the way the werke server writes it. */
export function toolAnswer(id: unknown, value: unknown, isError = false) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) } };
}

export interface FakeWerk {
  id: string;
  name: string;
  schedule: string;
  state: string;
  tags: string[];
  last_status?: string | null;
  last_result?: { outcome: string } | null;
}

/** The werke server's sign-in-by-code endpoints and a /mcp with list_werke, get_werk, set_tags. */
export function platformRoutes(state: {
  werke: FakeWerk[];
  token?: string;
  approveAfter?: number;
  deny?: boolean;
  revoked?: string[];
  issued?: number;
}): Record<string, Handler> {
  const token = state.token ?? "alice.secret-token";
  let polls = 0;
  const authorised = (req: IncomingMessage) =>
    req.headers.authorization === `Bearer ${token}` && !(state.revoked ?? []).includes(token);
  return {
    "POST /cli/device": (_req, body, res) => {
      const asked = JSON.parse(body);
      json(res, 201, {
        device_code: "device-123",
        user_code: "BCDF-GHJK",
        verification_uri: "https://app.example/cli/approve",
        verification_uri_complete: "https://app.example/cli/approve?code=BCDF-GHJK",
        expires_in: 600,
        interval: 0,
        asked,
      });
    },
    "POST /cli/device/token": (_req, _body, res) => {
      polls += 1;
      if (state.deny) return json(res, 400, { error: "access_denied" });
      if (polls <= (state.approveAfter ?? 1)) return json(res, 400, { error: "authorization_pending" });
      state.issued = (state.issued ?? 0) + 1;
      json(res, 200, {
        id: 12,
        name: "issued-name",
        scopes: ["read", "werke", "connectors", "recommendations"],
        token,
        url: "https://app.example/mcp",
      });
    },
    "POST /cli/token/revoke": (req, _body, res) => {
      if (!authorised(req)) return json(res, 401, { error: "unauthorized" });
      state.revoked = [...(state.revoked ?? []), token];
      res.writeHead(204).end();
    },
    ...Object.fromEntries(
      ["werke-author", "werke-review", "werke-apply-recommendation", "zettic-werke", "werke-apply"].map((name) => [
        `GET /cli/skills/${name}`,
        (req: IncomingMessage, _b: string, res: ServerResponse) => skill(req, res, name),
      ]),
    ),
    "POST /mcp": (req, body, res) => {
      if (!authorised(req)) return json(res, 401, { error: "unauthorized" });
      const msg = JSON.parse(body);
      if (msg.method === "tools/list") return json(res, 200, { jsonrpc: "2.0", id: msg.id, result: { tools: [] } });
      const { name, arguments: args } = msg.params;
      if (name === "list_werke") {
        return json(res, 200, toolAnswer(msg.id, { werke: state.werke, count: state.werke.length }));
      }
      const werk = state.werke.find((w) => w.id === args.werk_id);
      if (!werk) return json(res, 200, toolAnswer(msg.id, `No werk with id '${args.werk_id}'.`, true));
      if (name === "get_werk") return json(res, 200, toolAnswer(msg.id, { ...werk, stamp: "s1" }));
      if (name === "set_tags") {
        werk.tags = args.tags;
        return json(res, 200, toolAnswer(msg.id, { werk_id: werk.id, tags: werk.tags }));
      }
      json(res, 200, toolAnswer(msg.id, `Unknown tool ${name}`, true));
    },
  };

  function skill(req: IncomingMessage, res: ServerResponse, name: string) {
    if (!authorised(req)) return json(res, 401, { error: "unauthorized" });
    res.writeHead(200, { "content-type": "text/markdown" }).end(`---\nname: ${name}\n---\n# ${name}\n`);
  }
}

/** A prompter that answers from a list, in order. */
export function scripted(answers: string[]): Prompter & { asked: string[] } {
  const asked: string[] = [];
  return {
    interactive: true,
    asked,
    async ask(question: string) {
      asked.push(question);
      const next = answers.shift();
      if (next === undefined) throw new Error(`no scripted answer for: ${question}`);
      return next;
    },
  };
}

export const silent: Prompter = {
  interactive: false,
  async ask() {
    throw new Error("not interactive");
  },
};

/** Real git and other commands, but a fake ``claude`` that records its calls. */
export function withFakeClaude(opts: { missing?: boolean } = {}): Runner & { claude: { args: string[]; cwd: string }[] } {
  const calls: { args: string[]; cwd: string }[] = [];
  const run = (async (cmd: string, args: string[], o: { cwd: string; input?: string }): Promise<RunResult> => {
    if (cmd === "claude") {
      if (opts.missing) return { code: -1, stdout: "", stderr: "", missing: true };
      calls.push({ args, cwd: o.cwd });
      return { code: args[1] === "remove" ? 1 : 0, stdout: "", stderr: "" };
    }
    return execRunner(cmd, args, o);
  }) as Runner & { claude: typeof calls };
  run.claude = calls;
  return run;
}

export function makeCtx(over: Partial<Ctx> & { cwd: string; configDir: string }): Ctx & { output: string[]; errors: string[]; opened: string[] } {
  const output: string[] = [];
  const errors: string[] = [];
  const opened: string[] = [];
  const ctx: Ctx = {
    cwd: over.cwd,
    env: { ZETTIC_CONFIG_DIR: over.configDir, ZETTIC_NO_UPDATE_CHECK: "1", HOME: over.configDir, ...(over.env ?? {}) },
    out: (s) => output.push(s),
    err: (s) => errors.push(s),
    prompter: over.prompter ?? silent,
    fetch: over.fetch ?? fetch,
    run: over.run ?? withFakeClaude(),
    sleep: over.sleep ?? (async () => {}),
    openUrl: over.openUrl ?? (async (url) => {
      opened.push(url);
      return true;
    }),
    hostname: over.hostname ?? (() => "test-mbp.local"),
    self: over.self ?? { node: "/usr/local/bin/node", script: "/opt/zettic/dist/cli.js" },
    version: over.version ?? "0.1.0",
    now: over.now ?? (() => new Date("2026-11-28T10:00:00Z")),
    stdin: over.stdin ?? new PassThrough(),
    stdout: over.stdout ?? new PassThrough(),
  };
  return Object.assign(ctx, { output, errors, opened });
}
