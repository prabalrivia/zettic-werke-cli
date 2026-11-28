import { afterEach, describe, expect, it } from "vitest";

import { ServerClient } from "../src/server.js";
import { signInByCode } from "../src/signin.js";
import { fakeServer, type FakeServer, json } from "./helpers.js";

let server: FakeServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const REQUEST = { folder: "site", machine: "mbp", name: "site-mbp-0123", scopes: ["read", "werke", "connectors", "recommendations"] };

async function flow(answers: { status: number; body: unknown }[], interval = 2) {
  server = await fakeServer({
    "POST /cli/device": (_req, _body, res) =>
      json(res, 201, {
        device_code: "dev-1",
        user_code: "BCDF-GHJK",
        verification_uri: "https://app.example/cli/approve",
        verification_uri_complete: "https://app.example/cli/approve?code=BCDF-GHJK",
        expires_in: 600,
        interval,
      }),
    "POST /cli/device/token": (_req, _body, res) => {
      const next = answers.shift() ?? { status: 400, body: { error: "authorization_pending" } };
      json(res, next.status, next.body);
    },
  });
  const lines: string[] = [];
  const opened: string[] = [];
  const slept: number[] = [];
  const result = signInByCode(new ServerClient(server.url, { version: "0.1.0" }), REQUEST, {
    out: (s) => lines.push(s),
    openUrl: async (u) => {
      opened.push(u);
      return false;
    },
    sleep: async (ms) => {
      slept.push(ms);
    },
    now: () => Date.now() + slept.reduce((a, b) => a + b, 0),
  });
  return { result, lines, opened, slept };
}

describe("sign-in by code", () => {
  it("shows the code and address, opens the browser, and polls until approved", async () => {
    const issued = { id: 12, name: "site-mbp-0123", scopes: ["read", "werke"], token: "alice.t", url: "https://app.example/mcp" };
    const run = await flow([
      { status: 400, body: { error: "authorization_pending" } },
      { status: 400, body: { error: "slow_down" } },
      { status: 200, body: issued },
    ]);
    expect(await run.result).toEqual(issued);
    expect(run.lines.join("\n")).toContain("BCDF-GHJK");
    expect(run.lines.join("\n")).toContain("https://app.example/cli/approve?code=BCDF-GHJK");
    expect(run.opened).toEqual(["https://app.example/cli/approve?code=BCDF-GHJK"]);
    expect(run.slept).toEqual([2000, 2000, 7000]); // slow_down adds five seconds
    const asked = JSON.parse(server!.requests[0].body);
    expect(asked).toMatchObject({ folder: "site", machine: "mbp", name: "site-mbp-0123" });
    expect(asked.scopes).toEqual(["read", "werke", "connectors", "recommendations"]);
    expect(JSON.parse(server!.requests[1].body)).toEqual({ device_code: "dev-1" });
  });

  it("stops when the user denies it", async () => {
    const run = await flow([{ status: 400, body: { error: "access_denied" } }]);
    await expect(run.result).rejects.toThrow(/denied/);
  });

  it("stops when the code expires", async () => {
    const run = await flow([{ status: 400, body: { error: "expired_token" } }]);
    await expect(run.result).rejects.toThrow(/expired/);
  });

  it("gives up after the code's lifetime even if the server keeps saying pending", async () => {
    const run = await flow([], 300);
    await expect(run.result).rejects.toThrow(/expired/);
    expect(run.slept.length).toBeLessThanOrEqual(3);
  });
});
