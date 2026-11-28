import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { codexBlock, codexTrusted, hasWerke, mergeCodex, removeCodex, withoutWerke, writeCodex } from "../src/agents/codex.js";
import { tempDir } from "./helpers.js";

const BLOCK = codexBlock("/usr/local/bin/node", "/opt/zettic/dist/cli.js");

describe("the Codex project config", () => {
  it("starts the bridge with absolute paths and no folder path", () => {
    expect(BLOCK).toContain("[mcp_servers.werke]");
    expect(BLOCK).toContain('command = "/usr/local/bin/node"');
    expect(BLOCK).toContain('args = ["/opt/zettic/dist/cli.js", "mcp"]');
    expect(BLOCK).not.toContain("cwd");
  });

  it("escapes TOML strings", () => {
    expect(codexBlock('/a "b"\\c', "/d")).toContain('command = "/a \\"b\\"\\\\c"');
  });

  it("replaces only the werke table and its subtables, keeping everything else", () => {
    const before = [
      'model = "o4"',
      "",
      "[mcp_servers.github]",
      'command = "gh-mcp"',
      "",
      "[mcp_servers.werke]",
      'url = "https://old.example/mcp"',
      'bearer_token_env_var = "WERKE_MCP_TOKEN"',
      "",
      "[mcp_servers.werke.env]",
      'X = "1"',
      "",
      '[mcp_servers."werke".tools.list_werke]',
      "enabled = true",
      "",
      "# the fast profile",
      "[profiles.fast]",
      'model = "mini"',
      "",
    ].join("\n");
    const after = mergeCodex(before, BLOCK);
    expect(after).toContain('model = "o4"');
    expect(after).toContain("[mcp_servers.github]\ncommand = \"gh-mcp\"");
    expect(after).toContain("# the fast profile\n[profiles.fast]\nmodel = \"mini\"");
    expect(after).not.toContain("old.example");
    expect(after).not.toContain("WERKE_MCP_TOKEN");
    expect(after).not.toContain("[mcp_servers.werke.env]");
    expect(after).not.toContain("list_werke");
    expect(after.match(/\[mcp_servers\.werke\]/g)).toHaveLength(1);
    expect(mergeCodex(after, BLOCK)).toBe(after); // the same again changes nothing
  });

  it("does not take a table name inside a multi-line string for a table", () => {
    const text = ['notes = """', "[mcp_servers.werke]", '"""', "", "[mcp_servers.werke]", 'url = "x"', ""].join("\n");
    const out = withoutWerke(text);
    expect(out).toContain('notes = """\n[mcp_servers.werke]\n"""');
    expect(out).not.toContain('url = "x"');
  });

  it("is written, found and removed in the folder", () => {
    const root = tempDir();
    writeCodex(root, "/n", "/s");
    expect(hasWerke(readFileSync(join(root, ".codex", "config.toml"), "utf8"))).toBe(true);
    expect(removeCodex(root)).toBe(true);
    expect(existsSync(join(root, ".codex", "config.toml"))).toBe(false); // nothing else was in it
    mkdirSync(join(root, ".codex"), { recursive: true });
    writeFileSync(join(root, ".codex", "config.toml"), 'model = "o4"\n');
    writeCodex(root, "/n", "/s");
    removeCodex(root);
    expect(readFileSync(join(root, ".codex", "config.toml"), "utf8")).toBe('model = "o4"\n');
    expect(removeCodex(root)).toBe(false);
  });

  it("reads whether Codex trusts the project", () => {
    const home = tempDir();
    const root = "/work/site";
    mkdirSync(join(home, ".codex"));
    expect(codexTrusted(root, { CODEX_HOME: join(home, ".codex") })).toBeNull();
    writeFileSync(join(home, ".codex", "config.toml"), `[projects."/work/site"]\ntrust_level = "trusted"\n`);
    expect(codexTrusted(root, { CODEX_HOME: join(home, ".codex") })).toBe(true);
    writeFileSync(join(home, ".codex", "config.toml"), `[projects."/work/other"]\ntrust_level = "trusted"\n`);
    expect(codexTrusted(root, { CODEX_HOME: join(home, ".codex") })).toBe(false);
  });
});
