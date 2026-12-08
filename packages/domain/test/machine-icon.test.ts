import { describe, expect, it } from "vitest";
import {
  MACHINE_OS_MARKS,
  parseMachineIconName,
  resolveMachineOsMark,
} from "../src/machine-icon.js";

function linux(id: string | null, idLike: string[] = []) {
  return { family: "linux" as const, id, idLike };
}

describe("resolveMachineOsMark", () => {
  it("falls back to ID_LIKE, closest first, then to Tux", () => {
    expect(resolveMachineOsMark(linux("neon", ["ubuntu", "debian"]))).toBe(
      "ubuntu",
    );
    expect(resolveMachineOsMark(linux("cachyos", ["arch"]))).toBe("archlinux");
    expect(resolveMachineOsMark(linux("void"))).toBe("linux");
    expect(resolveMachineOsMark(linux(null))).toBe("linux");
  });
});

describe("machine icon names", () => {
  it("round-trip every kind and mark", () => {
    for (const kind of [
      "laptop",
      "desktop",
      "server",
      "cloud",
      null,
    ] as const) {
      for (const mark of [...MACHINE_OS_MARKS, null]) {
        const name =
          mark === null
            ? `machine:${kind ?? "unknown"}`
            : `machine:${kind ?? "unknown"}:${mark}`;
        expect(parseMachineIconName(name)).toEqual({ kind, mark });
      }
    }
  });

  it("does not claim other icon names", () => {
    for (const name of [
      "Laptop",
      "machine:",
      "machine:phone",
      "machine:laptop:beos",
      "machine:laptop:ubuntu:extra",
    ]) {
      expect(parseMachineIconName(name)).toBeNull();
    }
  });
});
