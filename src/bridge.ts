/** The bridge Codex starts (`zettic mcp`): newline-delimited JSON-RPC on stdin,
 * each message POSTed to the folder's server's `/mcp` with the folder's token, each answer
 * written as one line on stdout. Codex has no header command, so the token travels this way. */
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

import { parseRpcMessages } from "./server.js";

export interface BridgeOptions {
  input: Readable;
  output: Writable;
  log(line: string): void;
  server: string;
  token: string;
  folder: string;
  fetch?: typeof fetch;
  version?: string;
}

type Message = { id?: unknown; method?: string; result?: { protocolVersion?: unknown } };

export async function runBridge(opts: BridgeOptions): Promise<void> {
  const send = opts.fetch ?? fetch;
  let protocol: string | null = null;
  const lines = createInterface({ input: opts.input, crlfDelay: Infinity });
  // The agent that started the bridge may stop reading first (it quit): an EPIPE then ends the
  // bridge quietly instead of crashing it with an unhandled 'error'.
  let closed = false;
  const onError = (error: NodeJS.ErrnoException) => {
    closed = true;
    lines.close();
    if (error.code !== "EPIPE" && error.code !== "ERR_STREAM_DESTROYED") opts.log(`zettic mcp: ${error.message}`);
  };
  opts.output.on("error", onError);
  const write = (message: unknown) => {
    if (!closed) opts.output.write(`${JSON.stringify(message)}\n`);
  };
  const fail = (id: unknown, code: number, message: string) => write({ jsonrpc: "2.0", id, error: { code, message } });

  async function forward(line: string): Promise<void> {
    let message: Message;
    try {
      message = JSON.parse(line);
    } catch {
      fail(null, -32700, "Parse error");
      return;
    }
    const isRequest = message.id !== undefined && message.id !== null && typeof message.method === "string";
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${opts.token}`,
      "user-agent": `zettic/${opts.version ?? "bridge"}`,
    };
    if (protocol) headers["mcp-protocol-version"] = protocol;
    let res: Response;
    try {
      res = await send(`${opts.server}/mcp`, { method: "POST", headers, body: line });
    } catch (error) {
      if (isRequest) fail(message.id, -32603, `Could not reach ${opts.server}: ${(error as Error).message}`);
      else opts.log(`zettic mcp: could not reach ${opts.server}: ${(error as Error).message}`);
      return;
    }
    if (res.status === 401) {
      await res.body?.cancel();
      const hint = `This folder's token no longer works: run \`zettic login\` in ${opts.folder}.`;
      if (isRequest) fail(message.id, -32001, hint);
      else opts.log(`zettic mcp: ${hint}`);
      return;
    }
    const text = await res.text();
    let replies: unknown[] = [];
    try {
      replies = parseRpcMessages(res.headers.get("content-type"), text);
    } catch {
      replies = [];
    }
    if (!res.ok && !replies.length) {
      if (isRequest) fail(message.id, -32603, `The werke server answered HTTP ${res.status}: ${text.slice(0, 200)}`);
      else opts.log(`zettic mcp: HTTP ${res.status} for ${message.method ?? "a message"}`);
      return;
    }
    for (const reply of replies) {
      const r = reply as Message;
      if (message.method === "initialize" && r.id === message.id && typeof r.result?.protocolVersion === "string") {
        protocol = r.result.protocolVersion;
      }
      write(reply);
    }
  }

  const pending = new Set<Promise<void>>();
  try {
    for await (const line of lines) {
      if (closed) break;
      if (!line.trim()) continue;
      const task: Promise<void> = forward(line).finally(() => pending.delete(task));
      pending.add(task);
      // initialize goes first and alone: later messages carry its protocol version
      if (line.includes('"initialize"')) await task;
    }
    await Promise.all(pending);
  } finally {
    opts.output.off("error", onError);
  }
}
