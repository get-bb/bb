import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { localAccessTokenSource } from "./local-access.js";

describe("localAccessTokenSource", () => {
  const dirs: string[] = [];
  const dataDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "bb-local-access-"));
    dirs.push(dir);
    return dir;
  };

  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
  });

  it("reads the server's local access token, fresh each time, only for a daemon that shares the server's data dir", () => {
    const shared = dataDir();
    writeFileSync(join(shared, "local-access-token"), "first\n");
    const source = localAccessTokenSource(shared);
    expect(source?.()).toBe("bbl_first");
    writeFileSync(join(shared, "local-access-token"), "second\n");
    expect(source?.()).toBe("bbl_second");

    expect(localAccessTokenSource(dataDir())).toBeUndefined();
  });
});
