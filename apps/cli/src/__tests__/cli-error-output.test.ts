import { describe, expect, it } from "vitest";
import { isJsonInvocation } from "../cli-error-output.js";

describe("isJsonInvocation", () => {
  const cases: Array<[string[], boolean]> = [
    [["thread", "list", "--json"], true],
    [["thread", "log", "thr_1", "--format", "json"], true],
    [["thread", "log", "thr_1", "--format=json"], true],
    [["thread", "log", "thr_1", "--format", "minimal"], false],
    [["terminal", "create", "--thread", "thr_1", "--", "jq", "--json"], false],
    [["thread", "tell", "thr_1", "please use --json"], false],
  ];
  it.each(cases)("%j → %s", (args, expected) => {
    expect(isJsonInvocation(["node", "bb", ...args])).toBe(expected);
  });
});
