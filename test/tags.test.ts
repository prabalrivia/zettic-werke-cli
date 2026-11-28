import { describe, expect, it } from "vitest";

import { splitTags, validateTag, validateTags } from "../src/tags.js";

describe("tags", () => {
  it("are stored as the server stores them: trimmed, lowercase, inner spaces collapsed", () => {
    expect(validateTag("  My   Clinic ")).toBe("my clinic");
    expect(validateTag("curve-2")).toBe("curve-2");
  });

  it("follow the platform's rule", () => {
    expect(() => validateTag("a/b")).toThrow(/1–24/);
    expect(() => validateTag("")).toThrow(/1–24/);
    expect(() => validateTag("x".repeat(25))).toThrow(/1–24/);
    expect(() => validateTag(7)).toThrow(/1–24/);
  });

  it("are kept once each, in order", () => {
    expect(validateTags(["curve", "Curve", "clinic"])).toEqual(["curve", "clinic"]);
  });

  it("can be given with commas", () => {
    expect(splitTags(["curve, clinic", "ops", " "])).toEqual(["curve", "clinic", "ops"]);
  });
});
