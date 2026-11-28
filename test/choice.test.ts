import { describe, expect, it } from "vitest";

import { parseAgents, pickAgents } from "../src/agents/choice.js";

describe("the coding agents", () => {
  it("are read from --agent values, repeated or comma-separated, in a fixed order", () => {
    expect(parseAgents(["codex", "claude"])).toEqual(["claude", "codex"]);
    expect(parseAgents(["Claude Code,codex"])).toEqual(["claude", "codex"]);
    expect(parseAgents(["claude-code"])).toEqual(["claude"]);
    expect(() => parseAgents(["cursor"])).toThrow(/Unknown coding agent 'cursor'/);
  });

  it("are read from the answer to the question: a number, both, or names", () => {
    expect(pickAgents("1")).toEqual(["claude"]);
    expect(pickAgents("2")).toEqual(["codex"]);
    expect(pickAgents("1,2")).toEqual(["claude", "codex"]);
    expect(pickAgents("both")).toEqual(["claude", "codex"]);
    expect(pickAgents("claude and codex")).toEqual(["claude", "codex"]);
    expect(pickAgents("")).toBeNull();
    expect(pickAgents("4")).toBeNull();
  });
});
