import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { newer, startUpdateCheck } from "../src/update.js";
import { tempDir } from "./helpers.js";

function registry(latest: string, calls: string[]): typeof fetch {
  return (async (url: string | URL) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ version: latest }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

const NOW = Date.parse("2026-11-28T10:00:00Z");

describe("the update check", () => {
  it("compares versions", () => {
    expect(newer("0.2.0", "0.1.9")).toBe(true);
    expect(newer("0.10.0", "0.9.0")).toBe(true);
    expect(newer("0.1.0", "0.1.0")).toBe(false);
    expect(newer("1.0.0-beta.1", "0.9.0")).toBe(false); // never a pre-release
  });

  it("prints one line naming the new version and the update command", async () => {
    const dir = tempDir();
    const calls: string[] = [];
    const check = startUpdateCheck({ env: { ZETTIC_CONFIG_DIR: dir }, version: "0.1.0", fetch: registry("0.2.0", calls), now: () => NOW });
    await new Promise((r) => setTimeout(r, 50));
    const notice = await check.settled();
    expect(notice).toBe("A newer zettic is out: 0.2.0 (you have 0.1.0). Update with: npm i -g @zettic/werke@latest");
    expect(calls).toEqual(["https://registry.npmjs.org/@zettic%2Fwerke/latest"]);
    expect(JSON.parse(readFileSync(join(dir, "update-check.json"), "utf8")).latest).toBe("0.2.0");
  });

  it("asks the registry at most once a day", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "update-check.json"), JSON.stringify({ checked_at: NOW - 3600_000, latest: "0.3.0" }));
    const calls: string[] = [];
    const check = startUpdateCheck({ env: { ZETTIC_CONFIG_DIR: dir }, version: "0.1.0", fetch: registry("0.4.0", calls), now: () => NOW });
    expect(await check.settled()).toContain("0.3.0");
    expect(calls).toEqual([]);
  });

  it("is off with ZETTIC_NO_UPDATE_CHECK=1", async () => {
    const calls: string[] = [];
    const check = startUpdateCheck({ env: { ZETTIC_CONFIG_DIR: tempDir(), ZETTIC_NO_UPDATE_CHECK: "1" }, version: "0.1.0", fetch: registry("9.0.0", calls), now: () => NOW });
    expect(await check.settled()).toBeNull();
    expect(calls).toEqual([]);
  });

  it("never holds the command up: an unfinished check gives nothing", async () => {
    const slow = (() => new Promise<Response>(() => {})) as typeof fetch;
    const check = startUpdateCheck({ env: { ZETTIC_CONFIG_DIR: tempDir() }, version: "0.1.0", fetch: slow, now: () => NOW });
    const started = Date.now();
    expect(await check.settled()).toBeNull();
    check.stop();
    expect(Date.now() - started).toBeLessThan(100);
  });

  it("says nothing when the registry fails", async () => {
    const failing = (async () => {
      throw new Error("offline");
    }) as typeof fetch;
    const check = startUpdateCheck({ env: { ZETTIC_CONFIG_DIR: tempDir() }, version: "0.1.0", fetch: failing, now: () => NOW });
    await new Promise((r) => setTimeout(r, 20));
    expect(await check.settled()).toBeNull();
  });
});
