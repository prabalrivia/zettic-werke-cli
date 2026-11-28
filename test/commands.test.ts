import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";

import { run } from "../src/commands.js";
import { getCredential, putCredential } from "../src/credentials.js";
import { readFolderFile, writeFolderFile } from "../src/folder.js";
import { execRunner } from "../src/run.js";
import { fakeServer, type FakeServer, type FakeWerk, makeCtx, platformRoutes, scripted, tempDir, withFakeClaude } from "./helpers.js";

let server: FakeServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const WERKE: FakeWerk[] = [
  { id: "a1", name: "Daily spend", schedule: "0 9 * * *", state: "scheduled", tags: ["curve"], last_status: "ok", last_result: { outcome: "delivered" } },
  { id: "b2", name: "Clinic news", schedule: "every 60m", state: "paused", tags: ["clinic", "news"], last_status: null, last_result: null },
  { id: "c3", name: "Other", schedule: "0 7 * * 1", state: "scheduled", tags: ["home"] },
];

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === ".git") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...files(path));
    else out.push(path);
  }
  return out;
}

async function setUp(state: Parameters<typeof platformRoutes>[0] = { werke: structuredClone(WERKE) }) {
  server = await fakeServer(platformRoutes(state));
  const root = tempDir("folder-");
  await execRunner("git", ["init", "-q"], { cwd: root });
  const configDir = join(tempDir("config-"), "zettic");
  return { root, configDir, state };
}

async function initialised() {
  const s = await setUp();
  const ctx = makeCtx({ cwd: s.root, configDir: s.configDir });
  expect(await run(["init", "--server", server!.url, "--tags", "curve,clinic", "--agent", "claude", "--agent", "codex"], ctx)).toBe(0);
  return { ...s, ctx };
}

describe("zettic init", () => {
  it("signs in by code, writes the folder file and the skills, connects both agents picked, and syncs", async () => {
    const { root, configDir, ctx } = await initialised();
    const file = readFolderFile(root)!;
    expect(file.server).toBe(server!.url);
    expect(file.tags).toEqual(["curve", "clinic"]);
    expect(file.id).toMatch(/^f_[0-9a-f]{16}$/);
    expect(file.werke.items.map((w) => w.id)).toEqual(["a1", "b2"]);
    expect(file.werke.items[0]).toEqual({ id: "a1", name: "Daily spend", schedule: "0 9 * * *", state: "scheduled", tags: ["curve"], last_outcome: "delivered" });
    expect(file.werke.synced_at).toBe("2026-11-28T10:00:00.000Z");

    const cred = getCredential({ ZETTIC_CONFIG_DIR: configDir }, file.id!);
    expect(cred).toMatchObject({ server: server!.url, token: "alice.secret-token", token_id: 12 });
    const asked = JSON.parse(server!.requests.find((r) => r.path === "/cli/device")!.body);
    expect(asked.name).toBe(`${root.split("/").pop()}-test-mbp-${file.id!.slice(2, 6)}`.slice(0, 40).replace(/[-. _]+$/, ""));
    expect(asked.scopes).toEqual(["read", "werke", "connectors", "recommendations"]);
    expect(asked.machine).toBe("test-mbp");

    for (const path of files(root)) {
      expect(readFileSync(path, "utf8"), path).not.toContain("alice.secret-token");
    }
    for (const name of ["werke-author", "werke-review", "werke-apply-recommendation"]) {
      expect(readFileSync(join(root, ".claude", "skills", name, "SKILL.md"), "utf8")).toContain(`name: ${name}`);
      expect(readFileSync(join(root, ".agents", "skills", name, "SKILL.md"), "utf8")).toContain(`name: ${name}`);
    }
    expect(file.agents).toEqual(["claude", "codex"]);
    expect(readFileSync(join(root, ".codex", "config.toml"), "utf8")).toContain('args = ["/opt/zettic/dist/cli.js", "mcp"]');
    const claude = (ctx.run as ReturnType<typeof withFakeClaude>).claude;
    expect(claude.some((c) => c.args[1] === "add-json" && c.cwd === root)).toBe(true);
    const status = await execRunner("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: root });
    expect(status.stdout).toBe("");
    expect(ctx.output.join("\n")).toMatch(/trust dialog/);
    expect(ctx.opened[0]).toContain("BCDF-GHJK");
  });

  it("always asks for the server, with no default, and offers the tags in use", async () => {
    const { root, configDir } = await setUp();
    mkdirSync(join(root, ".zettic"));
    writeFileSync(join(root, ".zettic", "werke.json"), '{"tag": "curve"}');
    const prompter = scripted(["", server!.url, "news"]);
    const ctx = makeCtx({ cwd: root, configDir, prompter });
    expect(await run(["init", "--agent", "claude", "--no-skills"], ctx)).toBe(0);
    expect(prompter.asked[0]).toMatch(/server/i);
    expect(prompter.asked[1]).toMatch(/server/i); // an empty answer is asked again
    expect(prompter.asked[2]).toContain("curve"); // the folder's tag so far
    expect(ctx.output.join("\n")).toMatch(/clinic, curve, home, news/); // the tags in use
    expect(readFolderFile(root)!.tags).toEqual(["curve", "news"]); // the older one-tag form's tag stays first
    expect(existsSync(join(root, ".codex"))).toBe(false);
    expect(existsSync(join(root, ".claude", "skills"))).toBe(false);
  });

  it("keeps the folder's tags when the answer is empty", async () => {
    const { root, configDir } = await setUp();
    writeFolderFile(root, { version: 2, tags: ["clinic"], werke: { synced_at: null, items: [] } });
    const ctx = makeCtx({ cwd: root, configDir, prompter: scripted([server!.url, ""]) });
    expect(await run(["init", "--agent", "claude", "--no-skills"], ctx)).toBe(0);
    expect(readFolderFile(root)!.tags).toEqual(["clinic"]);
  });

  it("needs --server, --tags and --agent without a terminal", async () => {
    const { root, configDir } = await setUp();
    const ctx = makeCtx({ cwd: root, configDir });
    expect(await run(["init", "--tags", "curve", "--agent", "claude"], ctx)).toBe(1);
    expect(ctx.errors.join("\n")).toContain("--server");
    const ctx2 = makeCtx({ cwd: root, configDir });
    expect(await run(["init", "--server", server!.url, "--agent", "claude"], ctx2)).toBe(1);
    expect(ctx2.errors.join("\n")).toContain("--tags");
    const ctx3 = makeCtx({ cwd: root, configDir });
    expect(await run(["init", "--server", server!.url, "--tags", "curve"], ctx3)).toBe(1);
    expect(ctx3.errors.join("\n")).toContain("--agent claude or --agent codex");
    const ctx4 = makeCtx({ cwd: root, configDir });
    expect(await run(["init", "--server", server!.url, "--tags", "curve", "--agent", "cursor"], ctx4)).toBe(1);
    expect(ctx4.errors.join("\n")).toContain("Unknown coding agent 'cursor'");
    expect(server!.requests.filter((r) => r.path === "/cli/device")).toHaveLength(0); // asked before any sign-in
  });

  it("stops with nothing issued when the code is denied", async () => {
    const { root, configDir } = await setUp({ werke: [], deny: true });
    const ctx = makeCtx({ cwd: root, configDir });
    expect(await run(["init", "--server", server!.url, "--tags", "curve", "--agent", "claude"], ctx)).toBe(1);
    expect(ctx.errors.join("\n")).toMatch(/denied/);
    expect(existsSync(join(configDir, "credentials.json"))).toBe(false);
  });

  it("re-uses a folder token that still works instead of signing in again", async () => {
    const { root, configDir, ctx } = await initialised();
    const again = makeCtx({ cwd: root, configDir, run: ctx.run });
    expect(await run(["init", "--server", server!.url, "--tags", "curve"], again)).toBe(0);
    expect(server!.requests.filter((r) => r.path === "/cli/device")).toHaveLength(1);
  });

  it("says how to connect Claude Code later when claude is missing", async () => {
    const { root, configDir } = await setUp();
    const ctx = makeCtx({ cwd: root, configDir, run: withFakeClaude({ missing: true }) });
    expect(await run(["init", "--server", server!.url, "--tags", "curve", "--agent", "claude"], ctx)).toBe(0);
    expect(ctx.output.join("\n")).toContain("zettic connect");
  });

  it("leaves a tracked Codex config alone", async () => {
    const { root, configDir } = await setUp();
    mkdirSync(join(root, ".codex"));
    writeFileSync(join(root, ".codex", "config.toml"), 'model = "o4"\n');
    await execRunner("git", ["add", ".codex/config.toml"], { cwd: root });
    const ctx = makeCtx({ cwd: root, configDir });
    expect(await run(["init", "--server", server!.url, "--tags", "curve", "--agent", "codex"], ctx)).toBe(0);
    expect(readFileSync(join(root, ".codex", "config.toml"), "utf8")).toBe('model = "o4"\n');
    expect(ctx.output.join("\n")).toMatch(/tracked/);
  });
});

describe("the coding agent", () => {
  async function exclude(root: string): Promise<string> {
    return readFileSync(join(root, ".git", "info", "exclude"), "utf8");
  }

  it("is asked for, and only the one picked gets skills and a connection", async () => {
    const { root, configDir } = await setUp();
    const prompter = scripted([server!.url, "2", "curve"]);
    const ctx = makeCtx({ cwd: root, configDir, prompter });
    expect(await run(["init"], ctx)).toBe(0);
    expect(ctx.output.join("\n")).toContain("Which coding agent will you use in this folder?");
    expect(prompter.asked[1]).toMatch(/Pick 1 or 2/);
    expect(readFolderFile(root)!.agents).toEqual(["codex"]);
    expect(existsSync(join(root, ".agents", "skills", "werke-review", "SKILL.md"))).toBe(true);
    expect(existsSync(join(root, ".codex", "config.toml"))).toBe(true);
    expect(existsSync(join(root, ".claude"))).toBe(false);
    const claude = (ctx.run as ReturnType<typeof withFakeClaude>).claude;
    expect(claude.some((c) => c.args[1] === "add-json")).toBe(false);
    const lines = await exclude(root);
    expect(lines).toContain("/.agents/skills/werke-author/");
    expect(lines).toContain("/.codex/config.toml");
    expect(lines).not.toContain("/.claude/skills/");
  });

  it("can be Claude Code alone", async () => {
    const { root, configDir } = await setUp();
    const ctx = makeCtx({ cwd: root, configDir });
    expect(await run(["init", "--server", server!.url, "--tags", "curve", "--agent", "claude-code"], ctx)).toBe(0);
    expect(readFolderFile(root)!.agents).toEqual(["claude"]);
    expect(existsSync(join(root, ".claude", "skills", "werke-apply-recommendation", "SKILL.md"))).toBe(true);
    expect(existsSync(join(root, ".codex"))).toBe(false);
    expect(existsSync(join(root, ".agents"))).toBe(false);
    expect(await exclude(root)).not.toContain(".codex");
  });

  it("changes with connect --agent: a new agent is set up, a dropped one taken out", async () => {
    const { root, configDir, ctx: first } = await initialised();
    const ctx = makeCtx({ cwd: root, configDir, run: first.run });
    expect(await run(["connect", "--agent", "claude"], ctx)).toBe(0);
    expect(readFolderFile(root)!.agents).toEqual(["claude"]);
    expect(existsSync(join(root, ".codex", "config.toml"))).toBe(false);
    expect(existsSync(join(root, ".agents", "skills", "werke-review"))).toBe(false);
    expect(existsSync(join(root, ".claude", "skills", "werke-review", "SKILL.md"))).toBe(true);

    const back = makeCtx({ cwd: root, configDir, run: first.run });
    expect(await run(["connect", "--agent", "codex"], back)).toBe(0);
    expect(readFolderFile(root)!.agents).toEqual(["codex"]);
    expect(existsSync(join(root, ".agents", "skills", "werke-author", "SKILL.md"))).toBe(true);
    expect(existsSync(join(root, ".claude", "skills", "werke-review"))).toBe(false);
    const claude = (first.run as ReturnType<typeof withFakeClaude>).claude;
    expect(claude.at(-1)!.args.slice(0, 2)).toEqual(["mcp", "remove"]);
    const status = await execRunner("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: root });
    expect(status.stdout).toBe("");
  });

  it("keeps a folder's agents when init runs again and none is given", async () => {
    const { root, configDir, ctx: first } = await initialised();
    const again = makeCtx({ cwd: root, configDir, run: first.run });
    expect(await run(["init", "--server", server!.url, "--tags", "curve"], again)).toBe(0);
    expect(readFolderFile(root)!.agents).toEqual(["claude", "codex"]);
  });
});

describe("a folder set up by CLI 0.1.0", () => {
  it("gets the launchers on sync: its old skills are replaced and its agents recorded", async () => {
    const { root, configDir } = await initialised();
    const file = readFolderFile(root)!;
    delete file.agents;
    writeFolderFile(root, file);
    for (const dir of [".claude", ".agents"]) {
      for (const [old, now] of [["zettic-werke", "werke-author"], ["werke-apply", "werke-apply-recommendation"]]) {
        mkdirSync(join(root, dir, "skills", old), { recursive: true });
        writeFileSync(join(root, dir, "skills", old, "SKILL.md"), `---\nname: ${old}\ndescription: the long guide\n---\n# old\n`);
        rmSync(join(root, dir, "skills", now), { recursive: true });
      }
    }
    const ctx = makeCtx({ cwd: root, configDir });
    expect(await run(["sync"], ctx)).toBe(0);
    expect(readFolderFile(root)!.agents).toEqual(["claude", "codex"]);
    for (const dir of [".claude", ".agents"]) {
      expect(existsSync(join(root, dir, "skills", "zettic-werke"))).toBe(false);
      expect(existsSync(join(root, dir, "skills", "werke-apply"))).toBe(false);
      expect(readFileSync(join(root, dir, "skills", "werke-author", "SKILL.md"), "utf8")).toContain("name: werke-author");
      expect(existsSync(join(root, dir, "skills", "werke-apply-recommendation", "SKILL.md"))).toBe(true);
    }
    expect(ctx.output.join("\n")).toContain("Replaced the older skill .claude/skills/zettic-werke -> werke-author");
  });

  it("leaves a skill under an old name that this CLI did not write", async () => {
    const { root, configDir } = await initialised();
    mkdirSync(join(root, ".claude", "skills", "werke-apply"), { recursive: true });
    writeFileSync(join(root, ".claude", "skills", "werke-apply", "SKILL.md"), "---\nname: my-own-apply\n---\n");
    expect(await run(["sync"], makeCtx({ cwd: root, configDir }))).toBe(0);
    expect(readFileSync(join(root, ".claude", "skills", "werke-apply", "SKILL.md"), "utf8")).toContain("my-own-apply");
  });
});

describe("zettic headers", () => {
  it("prints exactly the folder's authorization header, from a subfolder too", async () => {
    const { root, configDir } = await initialised();
    const deep = join(root, "src");
    mkdirSync(deep);
    const ctx = makeCtx({ cwd: deep, configDir });
    expect(await run(["headers"], ctx)).toBe(0);
    expect(ctx.output).toEqual(['{"Authorization":"Bearer alice.secret-token"}']);
  });

  it("fails naming zettic login when the folder has no token", async () => {
    const root = tempDir();
    writeFolderFile(root, { version: 2, id: "f_0000000000000000", server: "https://x.example", tags: ["a"], werke: { synced_at: null, items: [] } });
    const ctx = makeCtx({ cwd: root, configDir: tempDir() });
    expect(await run(["headers"], ctx)).toBe(1);
    expect(ctx.output).toEqual([]);
    expect(ctx.errors.join("\n")).toContain("zettic login");
  });
});

describe("zettic tags, sync and adopt", () => {
  it("adds and removes tags, then rewrites the werke list", async () => {
    const { root, configDir } = await initialised();
    expect(await run(["tags", "add", "home"], makeCtx({ cwd: root, configDir }))).toBe(0);
    expect(readFolderFile(root)!.werke.items.map((w) => w.id)).toEqual(["a1", "b2", "c3"]);
    expect(await run(["tags", "remove", "clinic", "home"], makeCtx({ cwd: root, configDir }))).toBe(0);
    expect(readFolderFile(root)!.tags).toEqual(["curve"]);
    expect(readFolderFile(root)!.werke.items.map((w) => w.id)).toEqual(["a1"]);
    const last = makeCtx({ cwd: root, configDir });
    expect(await run(["tags", "remove", "curve"], last)).toBe(1);
    expect(last.errors.join("\n")).toMatch(/at least one/);
    const listed = makeCtx({ cwd: root, configDir });
    expect(await run(["tags"], listed)).toBe(0);
    expect(listed.output).toEqual(["curve"]);
  });

  it("puts a tag first with --first", async () => {
    const { root, configDir } = await initialised();
    expect(await run(["tags", "add", "news", "--first"], makeCtx({ cwd: root, configDir }))).toBe(0);
    expect(readFolderFile(root)!.tags).toEqual(["news", "curve", "clinic"]);
  });

  it("adopts a werk with the folder tag picked, keeping its other tags", async () => {
    const { root, configDir, state } = await initialised();
    const ctx = makeCtx({ cwd: root, configDir });
    expect(await run(["adopt", "c3"], ctx)).toBe(1); // two folder tags and no terminal
    expect(ctx.errors.join("\n")).toContain("--tag");
    expect(await run(["adopt", "c3", "--tag", "clinic"], makeCtx({ cwd: root, configDir }))).toBe(0);
    expect(state.werke.find((w) => w.id === "c3")!.tags).toEqual(["home", "clinic"]);
    expect(readFolderFile(root)!.werke.items.map((w) => w.id)).toContain("c3");
    const asked = makeCtx({ cwd: root, configDir, prompter: scripted(["1"]) });
    state.werke.push({ id: "d4", name: "D", schedule: "x", state: "scheduled", tags: [] });
    expect(await run(["adopt", "d4"], asked)).toBe(0);
    expect(state.werke.find((w) => w.id === "d4")!.tags).toEqual(["curve"]);
    expect(await run(["adopt", "--tag", "nope", "d4"], makeCtx({ cwd: root, configDir }))).toBe(1);
  });

  it("refuses to adopt a werk that already has ten tags", async () => {
    const { root, configDir, state } = await initialised();
    state.werke.push({ id: "e5", name: "E", schedule: "x", state: "scheduled", tags: Array.from({ length: 10 }, (_, i) => `t${i}`) });
    const ctx = makeCtx({ cwd: root, configDir });
    expect(await run(["adopt", "e5", "--tag", "curve"], ctx)).toBe(1);
    expect(ctx.errors.join("\n")).toMatch(/10 tags/);
  });

  it("syncs the werke list and refreshes the skills", async () => {
    const { root, configDir, state } = await initialised();
    state.werke[2].tags = ["curve"];
    writeFileSync(join(root, ".claude", "skills", "werke-review", "SKILL.md"), "old");
    writeFileSync(join(root, ".agents", "skills", "werke-review", "SKILL.md"), "old");
    expect(await run(["sync"], makeCtx({ cwd: root, configDir }))).toBe(0);
    expect(readFolderFile(root)!.werke.items.map((w) => w.id)).toEqual(["a1", "b2", "c3"]);
    expect(readFileSync(join(root, ".claude", "skills", "werke-review", "SKILL.md"), "utf8")).toContain("werke-review");
    expect(readFileSync(join(root, ".agents", "skills", "werke-review", "SKILL.md"), "utf8")).toContain("werke-review");
  });
});

describe("zettic status, login and logout", () => {
  it("reports the folder, and a token that stopped working", async () => {
    const { root, configDir, state } = await initialised();
    const ctx = makeCtx({ cwd: root, configDir });
    expect(await run(["status"], ctx)).toBe(0);
    const text = ctx.output.join("\n");
    expect(text).toContain(server!.url);
    expect(text).toContain("curve, clinic");
    expect(text).toMatch(/works/);
    expect(text).toMatch(/Agents\s+Claude Code and Codex/);
    expect(text).toContain("all written in .agents/skills/");
    state.revoked = ["alice.secret-token"];
    const later = makeCtx({ cwd: root, configDir });
    expect(await run(["status"], later)).toBe(0);
    expect(later.output.join("\n")).toMatch(/no longer works.*zettic login/);
  });

  it("signs out: the token is revoked and forgotten, and the agents' entries go", async () => {
    const { root, configDir, ctx: first, state } = await initialised();
    const id = readFolderFile(root)!.id!;
    const ctx = makeCtx({ cwd: root, configDir, run: first.run });
    expect(await run(["logout"], ctx)).toBe(0);
    expect(state.revoked).toEqual(["alice.secret-token"]);
    expect(getCredential({ ZETTIC_CONFIG_DIR: configDir }, id)).toBeNull();
    expect(existsSync(join(root, ".codex", "config.toml"))).toBe(false);
    const claude = (first.run as ReturnType<typeof withFakeClaude>).claude;
    expect(claude.at(-1)!.args.slice(0, 2)).toEqual(["mcp", "remove"]);
    expect(readFolderFile(root)!.tags).toEqual(["curve", "clinic"]); // the folder file stays
  });

  it("gives a copied folder its own id and token with login --new", async () => {
    const { root, configDir } = await initialised();
    const before = readFolderFile(root)!.id!;
    const ctx = makeCtx({ cwd: root, configDir });
    expect(await run(["login", "--new"], ctx)).toBe(0);
    const after = readFolderFile(root)!.id!;
    expect(after).not.toBe(before);
    const env = { ZETTIC_CONFIG_DIR: configDir };
    expect(getCredential(env, after)).not.toBeNull();
    expect(getCredential(env, before)).not.toBeNull(); // the original folder keeps its token
  });

  it("signs in again in place with login", async () => {
    const { root, configDir } = await initialised();
    putCredential({ ZETTIC_CONFIG_DIR: configDir }, readFolderFile(root)!.id!, {
      server: server!.url, token: "stale", token_id: 1, name: "x", scopes: ["read"], created_at: "x",
    });
    expect(await run(["login"], makeCtx({ cwd: root, configDir }))).toBe(0);
    expect(getCredential({ ZETTIC_CONFIG_DIR: configDir }, readFolderFile(root)!.id!)!.token).toBe("alice.secret-token");
  });

  it("asks for setup in a folder that has none", async () => {
    const ctx = makeCtx({ cwd: tempDir(), configDir: tempDir() });
    expect(await run(["sync"], ctx)).toBe(1);
    expect(ctx.errors.join("\n")).toContain("zettic init");
  });
});

describe("zettic itself", () => {
  it("prints its version and help, and refuses an unknown command or flag", async () => {
    const ctx = makeCtx({ cwd: tempDir(), configDir: tempDir() });
    expect(await run(["--version"], ctx)).toBe(0);
    expect(ctx.output).toEqual(["0.1.0"]);
    const help = makeCtx({ cwd: tempDir(), configDir: tempDir() });
    expect(await run(["--help"], help)).toBe(0);
    expect(help.output.join("\n")).toContain("zettic init");
    const bad = makeCtx({ cwd: tempDir(), configDir: tempDir() });
    expect(await run(["frobnicate"], bad)).toBe(1);
    expect(await run(["sync", "--nope"], bad)).toBe(1);
  });

  it("runs the bridge with the folder's token", async () => {
    const { root, configDir } = await initialised();
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let written = "";
    stdout.on("data", (c) => (written += c));
    const ctx = makeCtx({ cwd: root, configDir, stdin, stdout });
    const done = run(["mcp"], ctx);
    stdin.end(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
    expect(await done).toBe(0);
    expect(JSON.parse(written.trim())).toEqual({ jsonrpc: "2.0", id: 1, result: { tools: [] } });
  });
});
