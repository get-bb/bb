import { describe, expect, it } from "vitest";
import {
  MACHINE_OS_MARKS,
  machineIconName,
  parseMachineIconName,
  resolveMachineOsMark,
} from "../src/machine-icon.js";

function linux(id: string | null, idLike: string[] = []) {
  return { family: "linux" as const, id, idLike };
}

describe("resolveMachineOsMark", () => {
  it.each([
    ["ubuntu", "ubuntu"],
    ["debian", "debian"],
    ["fedora", "fedora"],
    ["arch", "archlinux"],
    ["omarchy", "omarchy"],
    ["linuxmint", "linuxmint"],
    ["nixos", "nixos"],
    ["pop", "popos"],
    ["opensuse-tumbleweed", "opensuse"],
    ["opensuse-leap", "opensuse"],
    ["manjaro", "manjaro"],
    ["endeavouros", "endeavouros"],
    ["alpine", "alpinelinux"],
    ["rhel", "redhat"],
    ["rocky", "rockylinux"],
    ["almalinux", "almalinux"],
    ["centos", "centos"],
    ["raspbian", "raspberrypi"],
    ["kali", "kalilinux"],
    ["gentoo", "gentoo"],
    ["zorin", "zorin"],
    ["elementary", "elementary"],
  ])("maps os-release ID %s to the %s mark", (id, mark) => {
    expect(resolveMachineOsMark(linux(id))).toBe(mark);
  });

  it("falls back to ID_LIKE, closest first, then to Tux", () => {
    expect(resolveMachineOsMark(linux("neon", ["ubuntu", "debian"]))).toBe(
      "ubuntu",
    );
    expect(resolveMachineOsMark(linux("cachyos", ["arch"]))).toBe("archlinux");
    expect(resolveMachineOsMark(linux("void"))).toBe("linux");
    expect(resolveMachineOsMark(linux(null))).toBe("linux");
  });

  it("marks macOS and Windows, and nothing for an unknown OS", () => {
    expect(
      resolveMachineOsMark({ family: "macos", id: null, idLike: [] }),
    ).toBe("apple");
    expect(
      resolveMachineOsMark({ family: "windows", id: null, idLike: [] }),
    ).toBe("windows");
    expect(
      resolveMachineOsMark({ family: "other", id: null, idLike: [] }),
    ).toBeNull();
    expect(resolveMachineOsMark(null)).toBeNull();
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

  it("names a machine by its kind and OS mark", () => {
    expect(
      machineIconName({ kind: "laptop", os: linux("omarchy", ["arch"]) }),
    ).toBe("machine:laptop:omarchy");
    expect(machineIconName({ kind: null, os: null })).toBe("machine:unknown");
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
