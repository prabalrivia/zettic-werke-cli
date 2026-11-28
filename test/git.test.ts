import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { addExcludes, EXCLUDE_MARK, isTracked } from "../src/git.js";
import { execRunner } from "../src/run.js";
import { tempDir } from "./helpers.js";

async function repo(): Promise<string> {
  const root = tempDir();
  await execRunner("git", ["init", "-q"], { cwd: root });
  return root;
}

describe("keeping the folder's files out of git", () => {
  it("adds each path once to the local exclude file under one mark", async () => {
    const root = await repo();
    const first = await addExcludes(root, [".zettic/", ".codex/config.toml"], execRunner);
    expect(first?.added).toEqual(["/.zettic/", "/.codex/config.toml"]);
    const again = await addExcludes(root, [".zettic/", ".claude/skills/werke-review/"], execRunner);
    expect(again?.added).toEqual(["/.claude/skills/werke-review/"]);
    const text = readFileSync(join(root, ".git", "info", "exclude"), "utf8");
    expect(text.split(EXCLUDE_MARK).length - 1).toBe(1);
    expect(text.match(/^\/\.zettic\/$/gm)).toHaveLength(1);
  });

  it("leaves git status clean", async () => {
    const root = await repo();
    await addExcludes(root, [".zettic/", ".codex/config.toml"], execRunner);
    mkdirSync(join(root, ".zettic"));
    writeFileSync(join(root, ".zettic", "werke.json"), "{}");
    mkdirSync(join(root, ".codex"));
    writeFileSync(join(root, ".codex", "config.toml"), "");
    const status = await execRunner("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: root });
    expect(status.stdout).toBe("");
  });

  it("anchors the paths at the repository's top for a folder inside it", async () => {
    const top = await repo();
    const sub = join(top, "apps", "site");
    mkdirSync(sub, { recursive: true });
    const done = await addExcludes(sub, [".zettic/"], execRunner);
    expect(done?.added).toEqual(["/apps/site/.zettic/"]);
  });

  it("does nothing outside git", async () => {
    expect(await addExcludes(tempDir(), [".zettic/"], execRunner)).toBeNull();
  });

  it("knows a tracked file", async () => {
    const root = await repo();
    mkdirSync(join(root, ".codex"));
    writeFileSync(join(root, ".codex", "config.toml"), "model = 'x'\n");
    expect(await isTracked(root, ".codex/config.toml", execRunner)).toBe(false);
    await execRunner("git", ["add", ".codex/config.toml"], { cwd: root });
    expect(await isTracked(root, ".codex/config.toml", execRunner)).toBe(true);
    expect(await isTracked(tempDir(), ".codex/config.toml", execRunner)).toBe(false);
  });
});
