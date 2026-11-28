import { afterEach, describe, expect, it } from "vitest";

import { CliError } from "../src/errors.js";
import { normaliseServer, parseRpcMessages, ServerClient, TokenRejected } from "../src/server.js";
import { fakeServer, type FakeServer, json, toolAnswer } from "./helpers.js";

let server: FakeServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

describe("the server address", () => {
  it("is https, without a trailing slash", () => {
    expect(normaliseServer("https://app.example.com/")).toBe("https://app.example.com");
    expect(normaliseServer(" app.example.com ")).toBe("https://app.example.com");
    expect(normaliseServer("http://localhost:8080/")).toBe("http://localhost:8080");
    expect(normaliseServer("http://127.0.0.1:9")).toBe("http://127.0.0.1:9");
  });

  it("refuses plain http elsewhere, and nonsense", () => {
    expect(() => normaliseServer("http://app.example.com")).toThrow(/https/);
    expect(() => normaliseServer("")).toThrow(CliError);
    expect(() => normaliseServer("ftp://x")).toThrow(/https/);
  });
});

describe("MCP answers", () => {
  it("come as JSON or as server-sent events", () => {
    expect(parseRpcMessages("application/json", '{"id":1}')).toEqual([{ id: 1 }]);
    const sse = 'event: message\ndata: {"id":1,\ndata: "result":{}}\n\nevent: message\ndata: {"id":2}\n\n';
    expect(parseRpcMessages("text/event-stream", sse)).toEqual([{ id: 1, result: {} }, { id: 2 }]);
    expect(parseRpcMessages("application/json", "")).toEqual([]);
  });
});

describe("calling a werke tool", () => {
  it("posts a stateless tools/call with the token and reads the tool's JSON", async () => {
    server = await fakeServer({
      "POST /mcp": (_req, body, res) => {
        const msg = JSON.parse(body);
        json(res, 200, toolAnswer(msg.id, { werke: [], echo: msg.params }));
      },
    });
    const client = new ServerClient(server.url, { version: "0.1.0" });
    const out = await client.callTool("tok", "list_werke", { include: "werk" });
    expect(out.echo).toEqual({ name: "list_werke", arguments: { include: "werk" } });
    const req = server.requests[0];
    expect(req.headers.authorization).toBe("Bearer tok");
    expect(req.headers.accept).toBe("application/json, text/event-stream");
    expect(req.headers["content-type"]).toBe("application/json");
    expect(req.headers["user-agent"]).toBe("zettic/0.1.0");
    expect(JSON.parse(req.body).method).toBe("tools/call");
  });

  it("turns a tool's refusal into a sentence and a 401 into a sign-in hint", async () => {
    let status = 200;
    server = await fakeServer({
      "POST /mcp": (_req, body, res) => {
        if (status === 401) return json(res, 401, { error: "unauthorized" });
        json(res, 200, toolAnswer(JSON.parse(body).id, "No werk with id 'x'.", true));
      },
    });
    const client = new ServerClient(server.url, { version: "0.1.0" });
    await expect(client.callTool("tok", "get_werk", { werk_id: "x" })).rejects.toThrow("No werk with id 'x'.");
    status = 401;
    await expect(client.callTool("tok", "get_werk", { werk_id: "x" })).rejects.toBeInstanceOf(TokenRejected);
  });
});

describe("sign-in requests", () => {
  it("names the field the server refused", async () => {
    server = await fakeServer({
      "POST /cli/device": (_req, _body, res) => json(res, 422, { errors: { name: "At most 40 characters." } }),
    });
    const client = new ServerClient(server.url, { version: "0.1.0" });
    await expect(client.startSignIn({ folder: "f", machine: "m", name: "n", scopes: ["read"] })).rejects.toThrow("At most 40 characters.");
  });

  it("says so when the address is rate-limited", async () => {
    server = await fakeServer({ "POST /cli/device": (_req, _body, res) => json(res, 429, { error: "slow" }) });
    const client = new ServerClient(server.url, { version: "0.1.0" });
    await expect(client.startSignIn({ folder: "f", machine: "m", name: "n", scopes: ["read"] })).rejects.toThrow(/Too many/);
  });

  it("revokes a token, and a token already gone is fine", async () => {
    let gone = false;
    server = await fakeServer({
      "POST /cli/token/revoke": (_req, _body, res) => {
        if (gone) return json(res, 401, {});
        gone = true;
        res.writeHead(204).end();
      },
    });
    const client = new ServerClient(server.url, { version: "0.1.0" });
    await client.revoke("tok");
    await client.revoke("tok");
    expect(server.requests.map((r) => r.headers.authorization)).toEqual(["Bearer tok", "Bearer tok"]);
  });

  it("gives null for a skill the server does not have", async () => {
    server = await fakeServer({});
    const client = new ServerClient(server.url, { version: "0.1.0" });
    expect(await client.skill("tok", "werke-review")).toBeNull();
  });
});
