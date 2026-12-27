import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compare, scan } from "../../../scripts/check-repo-rules.mjs";

const SCRIPT = fileURLToPath(
  new URL("../../../scripts/check-repo-rules.mjs", import.meta.url),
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
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "x");
}

function run(...args) {
  try {
    return {
      code: 0,
      out: execFileSync("node", [SCRIPT, ...args], {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, BB_REPO_RULES_ROOT: dir },
        stdio: ["ignore", "pipe", "pipe"],
      }),
    };
  } catch (error) {
    return { code: error.status, out: `${error.stdout}${error.stderr}` };
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "repo-rules-"));
  git("init", "-q");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("repo rules scan", () => {
  it("finds each rule's violations and skips tests, stories and build output", () => {
    put(
      "apps/app/src/A.tsx",
      [
        '<p className="text-[11px] text-sm" />',
        "const c = 'oklch(0.5 0 0 / 0.4)';",
        "const ok = 'oklch(0.5 0.02 250)';",
        'import * as d from "@radix-ui/react-dialog";',
      ].join("\n"),
    );
    put("apps/app/src/A.stories.tsx", '<p className="text-[11px]" />');
    put("apps/app/src/A.test.tsx", '<p className="text-[11px]" />');
    put("apps/app/dist/out.css", ".x{font-size:text-[9px]}");
    put("packages/shared-ui/src/s.css", "@scope (.root) { p { color: red } }");
    put("packages/x/src/pkg.ts", 'const name = "@scope/pkg";');
    put(
      "apps/server/test/db.test.ts",
      ["vi", 'mock("@bb/db", () => ({}));'].join("."),
    );
    put("packages/x/vitest.config.ts", "export default defineConfig({});");
    put(
      "packages/y/vitest.config.ts",
      "export default defineWorkspaceTestConfig({});",
    );
    git("add", "-A");

    const { counts } = scan(dir);

    expect(counts["no-arbitrary-text-size"]).toEqual({
      "apps/app/src/A.tsx": 1,
    });
    expect(counts["no-achromatic-oklch"]).toEqual({ "apps/app/src/A.tsx": 1 });
    expect(counts["no-direct-modal-primitive"]).toEqual({
      "apps/app/src/A.tsx": 1,
    });
    expect(counts["no-css-scope"]).toEqual({
      "packages/shared-ui/src/s.css": 1,
    });
    expect(counts["no-mocked-database"]).toEqual({
      "apps/server/test/db.test.ts": 1,
    });
    expect(counts["vitest-shared-worker-projects"]).toEqual({
      "packages/x/vitest.config.ts": 1,
    });
  });

  it("reports increases as new and decreases as stale", () => {
    const baseline = {
      "no-css-scope": { "a.css": 2, "gone.css": 1 },
    };
    const problems = compare(
      { "no-css-scope": { "a.css": 3, "b.css": 1 } },
      baseline,
    );
    expect(
      problems.map((problem) => [problem.kind, problem.rel]).sort(),
    ).toEqual([
      ["new", "a.css"],
      ["new", "b.css"],
      ["stale", "gone.css"],
    ]);
  });
});

describe("check-repo-rules CLI", { timeout: 30_000 }, () => {
  it("reports a new violation and refuses to baseline it without approval", () => {
    put("scripts/repo-rules-baseline.json", "{}");
    put("apps/app/src/A.tsx", '<p className="text-[13px]" />');
    git("add", "-A");
    const failed = run();
    expect(failed.code).toBe(1);
    expect(failed.out).toContain("typography token");

    expect(run("--write").code).toBe(1);
  });

  it("rejects a baseline raised relative to the base ref", () => {
    put("apps/app/src/A.tsx", '<p className="text-sm" />');
    git("add", "-A");
    expect(run("--write").code).toBe(0);
    commitAll();

    put("apps/app/src/A.tsx", '<p className="text-[13px]" />');
    expect(run("--write", "--allow-increase").code).toBe(0);

    expect(run().code).toBe(0);
    const failed = run("--base", "HEAD");
    expect(failed.code).toBe(1);
    expect(failed.out).toContain("baseline raised vs HEAD");
  });

  it("asks to lock in an improvement", () => {
    put("apps/app/src/A.tsx", '<p className="text-[13px]" />');
    git("add", "-A");
    run("--write", "--allow-increase");
    put("apps/app/src/A.tsx", '<p className="text-sm" />');
    const result = run();
    expect(result.code).toBe(1);
    expect(result.out).toContain("--write");
  });

  it("keeps other app code from importing the settings screen", () => {
    const importNav =
      'import { useSettingsNavState } from "@/components/settings/settings-nav";\n';
    put("apps/app/src/components/sidebar/Badge.tsx", importNav);
    put(
      "apps/app/src/components/dialogs/Dialog.tsx",
      'import { SettingsPage } from "../settings/SettingsPage";\n',
    );
    put("apps/app/src/components/settings/Page.tsx", importNav);
    put("apps/app/src/views/SettingsView.tsx", importNav);
    put("apps/app/src/components/sidebar/Badge.test.tsx", importNav);
    commitAll();
    expect(
      Object.keys(scan(dir).counts["settings-screen-stays-separate"]).sort(),
    ).toEqual([
      "apps/app/src/components/dialogs/Dialog.tsx",
      "apps/app/src/components/sidebar/Badge.tsx",
    ]);
  });
});
