import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CORE_GROWTH_LIMIT,
  findGrowthReason,
  isCoreFile,
} from "../../../scripts/check-core-size.mjs";

const SCRIPT = fileURLToPath(
  new URL("../../../scripts/check-core-size.mjs", import.meta.url),
);

let dir;

function put(rel, text) {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
}

function git(...args) {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" });
}

function commitAll() {
  git("add", "-A");
  git(
    "-c",
    "user.email=t@t",
    "-c",
    "user.name=t",
    "commit",
    "--allow-empty",
    "-qm",
    "x",
  );
}

function lines(count, text = "const a = 1;") {
  return `${text}\n`.repeat(count);
}

function run(description = "") {
  commitAll();
  const result = spawnSync("node", [SCRIPT, "--base", "HEAD^"], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      BB_CORE_SIZE_ROOT: dir,
      PR_DESCRIPTION: description,
    },
  });
  return { code: result.status, out: result.stdout + result.stderr };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "core-size-"));
  git("init", "-q");
  put("apps/app/src/old.ts", lines(80));
  commitAll();
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("check-core-size", { timeout: 30_000 }, () => {
  it("allows growth up to the limit", () => {
    put("apps/server/src/new.ts", lines(CORE_GROWTH_LIMIT));
    expect(run()).toEqual({
      code: 0,
      out: "bb's core changes by +50 lines.\n",
    });
  });

  it("asks for a reason above the limit and lists the files", () => {
    put("apps/server/src/new.ts", lines(CORE_GROWTH_LIMIT));
    put("apps/app/src/old.ts", lines(81));
    const failed = run("## What changed\n\nA new screen.");
    expect(failed.code).toBe(1);
    expect(failed.out).toContain("bb's core changes by +51 lines.");
    expect(failed.out).toContain("+50  apps/server/src/new.ts");
    expect(failed.out).toContain("Core growth:");
    const allowed = run("Core growth: The repair screen runs without plugins.");
    expect(allowed.code).toBe(0);
  });

  it("does not count tests, stories, blank lines or code outside core", () => {
    put("apps/app/src/a.test.ts", lines(200));
    put("apps/app/src/a.stories.tsx", lines(200));
    put("apps/app/src/blank.ts", lines(200, "  "));
    put("plugins/x/server.ts", lines(200));
    expect(run().out).toBe("bb's core changes by +0 lines.\n");
  });

  it("does not count code that moves inside core", () => {
    rmSync(join(dir, "apps/app/src/old.ts"));
    put("apps/app/src/moved/new.ts", lines(80));
    expect(run().out).toBe("bb's core changes by +0 lines.\n");
  });

  it("counts lines that look like diff headers", () => {
    put("apps/app/src/headers.ts", lines(60, "++ b/plugins/x.ts"));
    expect(run().code).toBe(1);
  });
});

describe("findGrowthReason", () => {
  it("reads the reason in plain text, a list or bold", () => {
    expect(findGrowthReason("a\nCore growth: sign-in\nb")).toBe("sign-in");
    expect(findGrowthReason("- **Core growth:** sign-in")).toBe("sign-in");
    expect(findGrowthReason("Core growth: sign-in\r\nb")).toBe("sign-in");
  });

  it("ignores missing reasons, placeholders and template comments", () => {
    expect(findGrowthReason("Core growth:\nNext line")).toBeNull();
    expect(findGrowthReason("Core growth: <why>")).toBeNull();
    expect(findGrowthReason("<!-- Core growth: sign-in -->")).toBeNull();
    expect(findGrowthReason("There is no core growth here")).toBeNull();
  });
});

describe("isCoreFile", () => {
  it("covers app and server source", () => {
    expect(isCoreFile("apps/app/src/main.tsx")).toBe(true);
    expect(isCoreFile("apps/server/src/db.ts")).toBe(true);
    expect(isCoreFile("apps/app/src/theme.css")).toBe(true);
    expect(isCoreFile("apps/app/scripts/build.ts")).toBe(false);
    expect(isCoreFile("packages/domain/src/index.ts")).toBe(false);
  });
});
