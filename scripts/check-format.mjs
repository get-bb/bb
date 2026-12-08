#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function compareFormat(unformatted, baseline) {
  const allowed = new Set(baseline);
  const live = new Set(unformatted);
  return {
    added: [...live].filter((file) => !allowed.has(file)).sort(),
    fixed: [...allowed].filter((file) => !live.has(file)).sort(),
  };
}

function listUnformatted(root) {
  const bin = join(root, "node_modules", ".bin", "oxfmt");
  if (!existsSync(bin)) {
    throw new Error(`oxfmt not found at ${bin}; run pnpm install first`);
  }
  let output = "";
  try {
    output = execFileSync(bin, ["--list-different", "."], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (error) {
    output = error.stdout ?? "";
  }
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .sort();
}

function main() {
  const root =
    process.env.BB_FORMAT_ROOT ??
    join(fileURLToPath(new URL(".", import.meta.url)), "..");
  const baselinePath = join(root, "scripts", "format-baseline.json");
  const unformatted = listUnformatted(root);
  if (process.argv.includes("--write")) {
    const baseline = existsSync(baselinePath)
      ? JSON.parse(readFileSync(baselinePath, "utf8"))
      : [];
    const { added } = compareFormat(unformatted, baseline);
    if (added.length > 0 && !process.argv.includes("--allow-increase")) {
      console.error(
        `Refusing to add files to the format baseline. Run pnpm exec oxfmt ${added.join(" ")}`,
      );
      process.exit(1);
    }
    writeFileSync(baselinePath, `${JSON.stringify(unformatted, null, 2)}\n`);
    console.log(`Wrote ${baselinePath} (${unformatted.length} files)`);
    return;
  }
  const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
  const { added, fixed } = compareFormat(unformatted, baseline);
  for (const file of added) {
    console.error(`${file}: not formatted. Run pnpm exec oxfmt ${file}`);
  }
  for (const file of fixed) {
    console.error(
      `${file}: now formatted. Lock it in: node scripts/check-format.mjs --write`,
    );
  }
  if (added.length > 0 || fixed.length > 0) {
    process.exit(1);
  }
  console.log(
    `Formatting OK (${unformatted.length} files still in scripts/format-baseline.json)`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
