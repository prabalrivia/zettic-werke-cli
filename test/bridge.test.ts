import { PassThrough, Writable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";

import { runBridge } from "../src/bridge.js";
import { fakeServer, type FakeServer, json } from "./helpers.js";

let server: FakeServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

async function bridge(lines: string[]): Promise<unknown[]> {
  const input = new PassThrough();
  const output = new PassThrough();
  let written = "";
  output.on("data", (chunk) => (written += chunk));
  const done = runBridge({ input, output, log: () => {}, server: server!.url, token: "tok", folder: "/work/site" });
  for (const line of lines) input.write(`${line}\n`);
  input.end();
  await done;
  return written.split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

describe("the bridge Codex starts", () => {
  it("forwards each message with the folder's token and writes each answer as one line", async () => {
    server = await fakeServer({
      "POST /mcp": (req, body, res) => {
        const msg = JSON.parse(body);
        if (msg.method === "notifications/initialized") return void res.writeHead(202).end();
        if (msg.method === "initialize") {
          return json(res, 200, { jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-06-18" } });
        }
        if (msg.method === "tools/list") {
          res.writeHead(200, { "content-type": "text/event-stream" });
          return void res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [], v: req.headers["mcp-protocol-version"] } })}\n\n`);
        }
        json(res, 200, { jsonrpc: "2.0", id: msg.id, result: {} });
      },
    });
    const out = await bridge([
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    ]);
    expect(out).toEqual([
      { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18" } },
      { jsonrpc: "2.0", id: 2, result: { tools: [], v: "2025-06-18" } },
    ]);
    expect(server.requests.every((r) => r.headers.authorization === "Bearer tok")).toBe(true);
  });

  it("answers a request with a sign-in hint when the token no longer works", async () => {
    server = await fakeServer({ "POST /mcp": (_req, _body, res) => json(res, 401, { error: "unauthorized" }) });
    const out = await bridge([JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" })]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ jsonrpc: "2.0", id: 7, error: { code: -32001 } });
    expect(JSON.stringify(out[0])).toContain("zettic login");
  });

  it("answers a line that is not JSON with a parse error", async () => {
    server = await fakeServer({});
    const out = await bridge(["{nope"]);
    expect(out).toEqual([{ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }]);
  });

  it("answers with an error when the server cannot be reached", async () => {
    server = await fakeServer({});
    const url = server.url;
    await server.close();
    server = { url, requests: [], close: async () => {} };
    const out = await bridge([JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" })]);
    expect(out[0]).toMatchObject({ id: 3, error: { code: -32603 } });
  });

  it("ends quietly when the agent stops reading (EPIPE), instead of crashing", async () => {
    server = await fakeServer({
      "POST /mcp": (_req, body, res) => json(res, 200, { jsonrpc: "2.0", id: JSON.parse(body).id, result: {} }),
    });
    const input = new PassThrough();
    const output = new Writable({
      write(_chunk, _enc, done) {
        done(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
      },
    });
    const logged: string[] = [];
    const done = runBridge({ input, output, log: (l) => logged.push(l), server: server!.url, token: "tok", folder: "/work/site" });
    input.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n');
    input.write('{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n');
    await expect(done).resolves.toBeUndefined();
    expect(logged).toEqual([]);
  });
});

