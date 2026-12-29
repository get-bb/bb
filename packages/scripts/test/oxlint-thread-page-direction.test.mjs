import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const OXLINT = join(ROOT, "node_modules", "oxlint", "bin", "oxlint");
const run = promisify(execFile);
let dir;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "bb-thread-page-direction-lint-"));
  await writeFile(
    join(dir, "oxlintrc.json"),
    JSON.stringify({
      plugins: [],
      jsPlugins: [join(ROOT, "scripts", "oxlint-plugin.mjs")],
      categories: { correctness: "off" },
      rules: { "bb/thread-page-direction": "error" },
    }),
  );
});

afterAll(() => rm(dir, { recursive: true, force: true }));

async function reportedLines(file, lines) {
  const target = join(dir, "apps/app/src", file);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, lines.join("\n"));
  const { stdout } = await run(
    process.execPath,
    [OXLINT, "-c", join(dir, "oxlintrc.json"), "-f", "unix", target],
    { cwd: dir },
  ).catch((error) => {
    if (error.code !== 1) throw error;
    return error;
  });
  return [...stdout.matchAll(/\.tsx:(\d+):\d+: .*thread-page-direction/g)].map(
    (match) => Number(match[1]),
  );
}

const IMPORTS = [
  'import { ThreadScreen } from "@/views/thread-detail/ThreadScreen";',
  'import type { Rows } from "../thread/timeline";',
  'export { rows } from "../thread/timeline/rows.js";',
  'export const lazy = () => import("@/views/thread-detail/ThreadScreen");',
  'import { usePaneContext } from "@/components/panes/PaneContext";',
  'import { FileTab } from "./FileTab";',
  "export const used = [ThreadScreen, usePaneContext, FileTab];",
];

describe("bb/thread-page-direction", () => {
  it("flags imports of the thread page in a part that other pages use too", async () => {
    expect(
      await reportedLines("components/secondary-panel/Panel.tsx", IMPORTS),
    ).toEqual([1, 2, 3, 4]);
  });

  it("flags only imports of the thread screen in the app around the pages", async () => {
    expect(await reportedLines("components/layout/App.tsx", IMPORTS)).toEqual([
      1, 4,
    ]);
  });

  it("leaves the thread page itself alone", async () => {
    expect(
      await reportedLines("views/thread-detail/View.tsx", IMPORTS),
    ).toEqual([]);
  });
});
