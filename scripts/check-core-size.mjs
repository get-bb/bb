#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

export const CORE_GROWTH_LIMIT = 50;

const CORE_FOLDERS = ["apps/app/src/", "apps/server/src/"];
const SOURCE_FILE = /\.(?:tsx?|css)$/u;
const TEST_FILE =
  /(?:\.(?:test|spec|stories)\.[^/]+$|\/(?:test|tests|__tests__|fixtures)\/)/u;

export function isCoreFile(path) {
  return (
    CORE_FOLDERS.some((folder) => path.startsWith(folder)) &&
    SOURCE_FILE.test(path) &&
    !TEST_FILE.test(path)
  );
}

export function growthByFile(diff) {
  const growth = new Map();
  let path = null;
  let inHeader = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      path = null;
      inHeader = true;
      continue;
    }
    if (inHeader) {
      const file = /^(?:--- a|\+\+\+ b)\/(.+?)\t?$/u.exec(line);
      if (file) path = file[1];
      if (line.startsWith("@@")) inHeader = false;
      continue;
    }
    if (path === null || !isCoreFile(path) || line.slice(1).trim() === "") {
      continue;
    }
    const change = line.startsWith("+") ? 1 : line.startsWith("-") ? -1 : 0;
    growth.set(path, (growth.get(path) ?? 0) + change);
  }
  return growth;
}

export function findGrowthReason(description) {
  const visible = description.replace(/<!--[\s\S]*?-->/gu, "");
  const match = /^[ \t>*_-]*core growth:[ \t*_]*(\S.*)$/imu.exec(visible);
  const reason = match?.[1].trim() ?? "";
  return reason === "" || /^<.*>$/u.test(reason) ? null : reason;
}

export function checkCoreSize({ diff, description }) {
  const growth = growthByFile(diff);
  const total = [...growth.values()].reduce((sum, lines) => sum + lines, 0);
  const size = `bb's core changes by ${total >= 0 ? "+" : ""}${total} lines.`;
  if (total <= CORE_GROWTH_LIMIT) return { ok: true, message: size };
  const reason = findGrowthReason(description);
  if (reason) return { ok: true, message: `${size} Reason: ${reason}` };
  const largest = [...growth]
    .filter(([, lines]) => lines > 0)
    .sort((left, right) => right[1] - left[1])
    .slice(0, 10)
    .map(([path, lines]) => `  +${lines}  ${path}`);
  return {
    ok: false,
    message: [
      size,
      ...largest,
      "",
      `New features belong in plugins where possible, so a pull request that adds more than ${CORE_GROWTH_LIMIT} lines to apps/app and apps/server needs a reason. Tests and blank lines don't count.`,
      "If this belongs in core, add this line to the pull request description:",
      "",
      "  Core growth: <why this can't be in a plugin>",
      "",
      "Saving the description runs this check again.",
    ].join("\n"),
  };
}

function main() {
  const args = process.argv.slice(2);
  const base = args[args.indexOf("--base") + 1];
  if (!args.includes("--base") || !base) {
    console.error("Usage: node scripts/check-core-size.mjs --base <commit>");
    return 2;
  }
  const root =
    process.env.BB_CORE_SIZE_ROOT ??
    fileURLToPath(new URL("..", import.meta.url));
  const diff = execFileSync(
    "git",
    [
      "-c",
      "core.quotePath=false",
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-renames",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--unified=0",
      base,
      "HEAD",
      "--",
      ...CORE_FOLDERS,
    ],
    { cwd: root, encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 },
  );
  const { ok, message } = checkCoreSize({
    diff,
    description: process.env.PR_DESCRIPTION ?? "",
  });
  if (ok) console.log(message);
  else console.error(message);
  return ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main();
}
