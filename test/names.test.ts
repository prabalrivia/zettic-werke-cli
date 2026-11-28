import { describe, expect, it } from "vitest";

import { machineName, tokenName } from "../src/names.js";

const RULE = /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/; // the server's token names

describe("the folder's token name", () => {
  it("is the folder, the machine and the folder id's first four characters", () => {
    expect(tokenName("zettic-werke", "my-laptop", "f_6b1c2e9a7d3f4e21")).toBe("zettic-werke-my-laptop-6b1c");
  });

  it("drops what the rule refuses and fits 40 characters", () => {
    const name = tokenName("Mein Projekt (alt)/ü", "a-very-long-machine-name-that-goes-on", "f_abcdef0123456789");
    expect(name.length).toBeLessThanOrEqual(40);
    expect(name).toMatch(RULE);
    expect(name.endsWith("-abcd")).toBe(true);
    const long = tokenName("x".repeat(80), "mbp", "f_0000aaaa00000000");
    expect(long.length).toBeLessThanOrEqual(40);
    expect(long.endsWith("-mbp-0000")).toBe(true);
  });

  it("starts with a letter or digit even for a dot folder", () => {
    expect(tokenName(".dotfiles", "mbp", "f_1234123412341234")).toMatch(RULE);
    expect(tokenName("...", "", "f_1234123412341234")).toMatch(RULE);
  });

  it("names the machine without its domain", () => {
    expect(machineName("my-laptop.local")).toBe("my-laptop");
    expect(machineName("")).toBe("machine");
  });
});
