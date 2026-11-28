import { readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { configDir, credentialsPath, getCredential, loadCredentials, putCredential, removeCredential } from "../src/credentials.js";
import { tempDir } from "./helpers.js";

const cred = {
  server: "https://app.example.com",
  token: "alice.secret",
  token_id: 12,
  name: "zettic-werke-mbp-0123",
  scopes: ["read", "werke"],
  created_at: "2026-11-28T10:00:00Z",
};

describe("credentials on the machine", () => {
  it("lives under ZETTIC_CONFIG_DIR, or ~/.config/zettic", () => {
    expect(configDir({ ZETTIC_CONFIG_DIR: "/x/y" })).toBe("/x/y");
    expect(configDir({ HOME: "/home/u" })).toBe("/home/u/.config/zettic");
  });

  it("keeps one entry per folder id, readable by the user only", () => {
    const dir = join(tempDir(), "zettic");
    const env = { ZETTIC_CONFIG_DIR: dir };
    putCredential(env, "f_a", cred);
    putCredential(env, "f_b", { ...cred, token: "alice.other" });
    expect(getCredential(env, "f_a")?.token).toBe("alice.secret");
    expect(getCredential(env, "f_b")?.token).toBe("alice.other");
    expect(statSync(credentialsPath(env)).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(readdirSync(dir)).toEqual(["credentials.json"]); // no temporary file left behind
    expect(removeCredential(env, "f_a")).toBe(true);
    expect(removeCredential(env, "f_a")).toBe(false);
    expect(getCredential(env, "f_a")).toBeNull();
    expect(Object.keys(loadCredentials(env).folders)).toEqual(["f_b"]);
  });

  it("is empty when there is no file, and names a broken one", () => {
    const dir = tempDir();
    expect(loadCredentials({ ZETTIC_CONFIG_DIR: dir }).folders).toEqual({});
    writeFileSync(join(dir, "credentials.json"), "nope");
    expect(() => loadCredentials({ ZETTIC_CONFIG_DIR: dir })).toThrow(/credentials\.json/);
  });
});
