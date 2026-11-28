import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { claudeEntry, claudeState, connectClaude, disconnectClaude, shellQuote } from "../src/agents/claude.js";
import { tempDir, withFakeClaude } from "./helpers.js";

const SELF = { node: "/usr/local/bin/node", script: "/opt/my zettic/dist/cli.js" };

describe("Claude Code's local-scope entry", () => {
  it("is an HTTP server whose header command prints the folder's token", () => {
    expect(claudeEntry("https://app.example.com", SELF)).toEqual({
      type: "http",
      url: "https://app.example.com/mcp",
      headersHelper: "'/usr/local/bin/node' '/opt/my zettic/dist/cli.js' headers",
    });
    expect(shellQuote("it's")).toBe("'it'\\''s'");
  });

  it("is added in the folder's local scope, replacing an older one", async () => {
    const run = withFakeClaude();
    const root = tempDir();
    expect(await connectClaude(root, "https://x.example", SELF, run)).toBe("connected");
    expect(run.claude.map((c) => c.args.slice(0, 4))).toEqual([
      ["mcp", "remove", "--scope", "local"],
      ["mcp", "add-json", "--scope", "local"],
    ]);
    expect(run.claude.every((c) => c.cwd === root)).toBe(true);
    const added = run.claude[1].args;
    expect(added[4]).toBe("werke");
    expect(JSON.parse(added[5]).headersHelper).toContain("headers");
  });

  it("says when the claude command is missing", async () => {
    const run = withFakeClaude({ missing: true });
    expect(await connectClaude(tempDir(), "https://x.example", SELF, run)).toBe("missing");
    expect(await disconnectClaude(tempDir(), run)).toBe("missing");
  });

  it("reads the entry and the folder's trust from Claude Code's settings", () => {
    const home = tempDir();
    const root = "/work/site";
    expect(claudeState(root, { HOME: home })).toBeNull();
    writeFileSync(join(home, ".claude.json"), JSON.stringify({
      projects: { "/work/site": { hasTrustDialogAccepted: false, mcpServers: { werke: { type: "http" } } } },
    }));
    expect(claudeState(root, { HOME: home })).toEqual({ entry: true, trusted: false });
    writeFileSync(join(home, ".claude.json"), JSON.stringify({ projects: {} }));
    expect(claudeState(root, { HOME: home })).toEqual({ entry: false, trusted: false });
    const dir = tempDir();
    writeFileSync(join(dir, ".claude.json"), JSON.stringify({
      projects: { "/work/site": { hasTrustDialogAccepted: true, mcpServers: {} } },
    }));
    expect(claudeState(root, { HOME: home, CLAUDE_CONFIG_DIR: dir })).toEqual({ entry: false, trusted: true });
  });
});
