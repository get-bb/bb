import { describe, expect, it } from "vitest";
import {
  parsePageParameter,
  parsePerPageParameter,
} from "../../src/routes/skills-registry.js";

describe("registry pagination parameters", () => {
  it.each([
    ["0", 0],
    ["17", 17],
    ["100000", 100_000],
  ])("parses page %s", (value, expected) => {
    expect(parsePageParameter(value)).toBe(expected);
  });

  it.each(["-1", "1.5", "100001", "9007199254740992"])(
    "rejects page %s",
    (value) => {
      expect(() => parsePageParameter(value)).toThrowError(
        "page must be a nonnegative integer no greater than 100000",
      );
    },
  );

  it.each([
    ["1", 1],
    ["24", 24],
    ["100", 100],
  ])("parses perPage %s", (value, expected) => {
    expect(parsePerPageParameter(value)).toBe(expected);
  });

  it.each(["0", "101", "9007199254740992"])(
    "rejects out-of-range perPage %s",
    (value) => {
      expect(() => parsePerPageParameter(value)).toThrowError(
        "perPage must be between 1 and 100",
      );
    },
  );

  it.each(["-1", "1.5", "nope"])("rejects malformed perPage %s", (value) => {
    expect(() => parsePerPageParameter(value)).toThrowError(
      "perPage must be a positive integer",
    );
  });
});
