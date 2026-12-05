import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { daemonFolderName } from "@bb-box/agents-computers/folder";
import { describe, expect, it } from "vitest";
import { daemonFolder } from "../src/folder.ts";

describe("the daemon's own folder", () => {
  it("is one per server, by its host and port, under ~/.bb-box/daemon: never ~/.agents", () => {
    const home = mkdtempSync(join(tmpdir(), "bb-box-folder-"));
    expect(daemonFolderName("https://bb.example.com")).toBe(
      "bb.example.com-443",
    );
    expect(daemonFolderName("http://127.0.0.1:4500/open/machines")).toBe(
      "127.0.0.1-4500",
    );
    expect(daemonFolderName("http://[::1]:8080")).toBe("__1-8080");
    expect(
      daemonFolder({
        home,
        given: undefined,
        server: "https://Bb.Example.com/",
      }),
    ).toBe(join(home, ".bb-box/daemon/bb.example.com-443"));
    expect(
      daemonFolder({
        home,
        given: "/srv/its-own",
        server: "https://bb.example.com",
      }),
    ).toBe("/srv/its-own");
    expect(() =>
      daemonFolder({ home, given: undefined, server: "nonsense" }),
    ).toThrow("nonsense is not a server's address.");
  });

  it("with no server, is the one bb box it is paired with; none, or several said by name", () => {
    const home = mkdtempSync(join(tmpdir(), "bb-box-folder-"));
    // Agents' own daemon's pairing is no bb box's.
    mkdirSync(join(home, ".agents"), { recursive: true });
    writeFileSync(join(home, ".agents", "daemon.json"), "{}");
    expect(daemonFolder({ home, given: undefined, server: undefined })).toBe(
      undefined,
    );
    const one = join(home, ".bb-box/daemon/a.example-443");
    mkdirSync(one, { recursive: true });
    writeFileSync(join(one, "daemon.json"), "{}");
    // A folder with no pairing in it does not count.
    mkdirSync(join(home, ".bb-box/daemon/unpaired-443"), { recursive: true });
    expect(daemonFolder({ home, given: undefined, server: undefined })).toBe(
      one,
    );
    const two = join(home, ".bb-box/daemon/b.example-443");
    mkdirSync(two, { recursive: true });
    writeFileSync(join(two, "daemon.json"), "{}");
    expect(() =>
      daemonFolder({ home, given: undefined, server: undefined }),
    ).toThrow(
      /paired with more than one bb box \(a\.example-443, b\.example-443, in .*\)\. Say which/,
    );
  });
});
