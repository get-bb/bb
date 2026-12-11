import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { createSecretBox, loadSecretBox } from "./secrets.js";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("secret box", () => {
  it("opens what it sealed and nothing else", () => {
    const box = createSecretBox(randomBytes(32));
    const sealed = box.seal("Bearer abc", "headers:one");
    expect(sealed).not.toContain("abc");
    expect(box.open(sealed, "headers:one")).toBe("Bearer abc");

    expect(box.open(sealed, "headers:two")).toBeNull();
    expect(
      createSecretBox(randomBytes(32)).open(sealed, "headers:one"),
    ).toBeNull();
  });

  it("refuses a shortened authentication tag", () => {
    const box = createSecretBox(randomBytes(32));
    const [version, iv, body, tag = ""] = box.seal("secret", "p").split(".");
    for (const keep of [6, 11, 16, 21]) {
      expect(
        box.open([version, iv, body, tag.slice(0, keep)].join("."), "p"),
      ).toBeNull();
    }
  });

  it("refuses text that was changed", () => {
    const box = createSecretBox(randomBytes(32));
    const parts = box.seal("secret", "p").split(".");
    const body = Buffer.from(parts[2] ?? "", "base64url");
    body[0] = (body[0] ?? 0) ^ 1;
    parts[2] = body.toString("base64url");
    expect(box.open(parts.join("."), "p")).toBeNull();
    expect(box.open("not sealed", "p")).toBeNull();
  });

  it("keeps one key per directory", () => {
    const directory = mkdtempSync(join(tmpdir(), "bb-mcp-gateway-key-"));
    directories.push(directory);
    const sealed = loadSecretBox(directory).seal("x", "p");
    expect(loadSecretBox(directory).open(sealed, "p")).toBe("x");
  });

  it.skipIf(process.platform === "win32")(
    "makes the key readable by the owner only",
    () => {
      const directory = mkdtempSync(join(tmpdir(), "bb-mcp-gateway-key-"));
      directories.push(directory);
      loadSecretBox(directory);
      expect(statSync(join(directory, "master.key")).mode & 0o777).toBe(0o600);
    },
  );
});
