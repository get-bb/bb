import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const OXLINT = join(ROOT, "node_modules", "oxlint", "bin", "oxlint");
const run = promisify(execFile);
let dir;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "bb-activity-animation-lint-"));
  await writeFile(
    join(dir, "oxlintrc.json"),
    JSON.stringify({
      plugins: [],
      jsPlugins: [join(ROOT, "scripts", "oxlint-plugin.mjs")],
      categories: { correctness: "off" },
      rules: { "bb/no-raw-activity-animation": "error" },
    }),
  );
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function lintLines(source) {
  const file = join(dir, "view.tsx");
  await writeFile(file, source);
  const result = await run(
    process.execPath,
    [OXLINT, "-c", join(dir, "oxlintrc.json"), "-f", "unix", file],
    { cwd: dir },
  ).catch((error) => {
    if (error.code !== 1) throw error;
    return error;
  });
  return {
    lines: [
      ...result.stdout.matchAll(/view\.tsx:(\d+):\d+: .*no-raw-activity/g),
    ].map((match) => Number(match[1])),
    output: `${result.stdout}${result.stderr}`,
  };
}

describe("bb/no-raw-activity-animation", () => {
  it("flags raw activity animation classes in strings, templates and variants", async () => {
    const { lines, output } = await lintLines(
      [
        "export const views = [",
        '  <span className="size-3 animate-spin" />,',
        '  <span className={busy ? "animate-pulse bg-success" : "bg-muted"} />,',
        "  <span className={`size-2 animate-shine-icon ${tone}`} />,",
        '  <span className="motion-safe:animate-pulse" />,',
        '  <span className="bb-motion-spin" />,',
        "];",
      ].join("\n"),
    );

    expect(lines, output).toEqual([2, 3, 4, 5, 6]);
  });

  it("allows the motion component and unrelated animate utilities", async () => {
    const { lines, output } = await lintLines(
      [
        'import { ActivityMotion } from "@bb/shared-ui/activity-motion";',
        "export const views = [",
        '  <ActivityMotion motion="spin" icon="Spinner" />,',
        '  <span className="animate-in fade-in-0 zoom-in-95" />,',
        '  <span className="data-[state=open]:animate-in" />,',
        '  <span title="spinning animate-spinner-label" />,',
        "];",
      ].join("\n"),
    );

    expect(lines, output).toEqual([]);
  });
});
