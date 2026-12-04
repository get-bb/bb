import { execFile } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

const packageRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));
const drizzleKitBin = join(
  packageRoot,
  "node_modules",
  "drizzle-kit",
  "bin.cjs",
);
const run = promisify(execFile);

function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();
}

let workDir: string | undefined;

afterEach(() => {
  if (workDir !== undefined) rmSync(workDir, { recursive: true, force: true });
  workDir = undefined;
});

describe("drizzle migrations", () => {
  it("match src/schema.ts, so generating produces nothing new", async () => {
    workDir = mkdtempSync(join(tmpdir(), "bb-db-migrations-"));
    const out = join(workDir, "drizzle");
    cpSync(join(packageRoot, "drizzle"), out, { recursive: true });
    const before = listFiles(out);
    const config = join(workDir, "drizzle.config.mjs");
    writeFileSync(
      config,
      `export default ${JSON.stringify({
        schema: "./src/schema.ts",
        out: relative(packageRoot, out),
        dialect: "sqlite",
      })};\n`,
    );

    const { stdout } = await run(
      process.execPath,
      [drizzleKitBin, "generate", "--config", config],
      { cwd: packageRoot },
    );

    expect(
      listFiles(out),
      "src/schema.ts and drizzle/ are out of sync. Change the schema and run `pnpm --filter @bb/db db:generate`; never hand-edit drizzle/meta/*_snapshot.json or migration SQL.",
    ).toEqual(before);
    expect(stdout).toContain("No schema changes");
  }, 60_000);
});
