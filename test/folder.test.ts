import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { CliError } from "../src/errors.js";
import { findFolder, folderFilePath, newFolderId, parseFolderFile, readFolderFile, writeFolderFile } from "../src/folder.js";
import { tempDir } from "./helpers.js";

describe("the folder file", () => {
  it("reads the older one-tag form as one tag, with no id or server", () => {
    const file = parseFolderFile('{"tag": "Curve"}');
    expect(file).toEqual({ version: 2, tags: ["curve"], werke: { synced_at: null, items: [] } });
  });

  it("reads the new form", () => {
    const text = JSON.stringify({
      version: 2,
      id: "f_0123456789abcdef",
      server: "https://app.example.com",
      tags: ["curve", "clinic"],
      werke: { synced_at: "2026-11-28T10:00:00Z", items: [{ id: "a1", name: "A", schedule: "0 9 * * *", state: "scheduled", tags: ["curve"], last_outcome: "ok" }] },
    });
    const file = parseFolderFile(text);
    expect(file.tags).toEqual(["curve", "clinic"]);
    expect(file.werke.items[0].id).toBe("a1");
    expect(file.server).toBe("https://app.example.com");
  });

  it("names the problem in a bad file", () => {
    expect(() => parseFolderFile("{not json")).toThrow(CliError);
    expect(() => parseFolderFile('{"tags": "curve"}')).toThrow(/tags/);
    expect(() => parseFolderFile('{"tags": ["Bad/Tag"]}')).toThrow(/1–24/);
    expect(() => parseFolderFile("[]")).toThrow(/object/);
  });

  it("writes the new form, holding no secret, and reads it back", () => {
    const root = tempDir();
    const file = { version: 2 as const, id: newFolderId(), server: "https://x.example", tags: ["curve"], werke: { synced_at: null, items: [] } };
    writeFolderFile(root, file);
    const text = readFileSync(join(root, ".zettic", "werke.json"), "utf8");
    expect(text.endsWith("\n")).toBe(true);
    expect(readFolderFile(root)).toEqual(file);
    expect(file.id).toMatch(/^f_[0-9a-f]{16}$/);
  });

  it("is missing in a folder that was never set up", () => {
    expect(readFolderFile(tempDir())).toBeNull();
  });

  it("is found from a subfolder, the nearest one first", () => {
    const root = tempDir();
    mkdirSync(join(root, ".zettic"));
    writeFileSync(join(root, ".zettic", "werke.json"), '{"tag": "curve"}');
    const deep = join(root, "src", "lib");
    mkdirSync(deep, { recursive: true });
    expect(findFolder(deep)).toBe(root);
    expect(findFolder(tempDir())).toBeNull();
  });

  it("keeps the folder's coding agents, and refuses one it does not know", () => {
    const root = tempDir();
    writeFolderFile(root, { version: 2, tags: ["a"], agents: ["codex"], werke: { synced_at: null, items: [] } });
    expect(readFolderFile(root)!.agents).toEqual(["codex"]);
    expect(JSON.parse(readFileSync(folderFilePath(root), "utf8")).agents).toEqual(["codex"]);
    expect(parseFolderFile('{"tags": ["a"]}').agents).toBeUndefined();
    expect(() => parseFolderFile('{"tags": ["a"], "agents": ["cursor"]}')).toThrow(/agents must be a list of claude and codex/);
  });
});
