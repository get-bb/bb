import { describe, expect, it } from "vitest";
import { createTerminalOutputLineReader } from "../src/terminal-output.js";

describe("lifecycle script output", () => {
  it("keeps partial runs and replaces progress between chunks", () => {
    const reader = createTerminalOutputLineReader();
    expect(reader.push("still working\r")).toEqual([]);
    expect(reader.push("")).toEqual([]);
    expect(reader.push("\u001b[32mdone\u001b[0m\r")).toEqual([]);
    expect(reader.push("\n  \nfirst\nsec")).toEqual(["done", "first"]);
    expect(reader.push("ond\rthird\nlast")).toEqual(["third"]);
    expect(reader.flush()).toEqual(["last"]);
    expect(reader.flush()).toEqual([]);
  });
});
