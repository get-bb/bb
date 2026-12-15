import { join } from "node:path";
import semver from "semver";
import { derivePluginId } from "@bb/domain";
import { readPluginPackageJsonFile } from "@bb/plugin-build";

const fields = ["devDependencies", "peerDependencies", "dependencies"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function contractRanges(
  packageJson: unknown,
): Readonly<Record<string, string>> {
  const ranges: Record<string, string> = {};
  if (!isRecord(packageJson)) return ranges;
  for (const field of fields) {
    const dependencies = packageJson[field];
    if (!isRecord(dependencies)) continue;
    for (const [name, range] of Object.entries(dependencies)) {
      if (typeof range !== "string" || semver.validRange(range) === null)
        continue;
      try {
        ranges[derivePluginId(name)] = range;
      } catch {
        continue;
      }
    }
  }
  return ranges;
}

export async function readContractRanges(rootDir: string) {
  return contractRanges(
    await readPluginPackageJsonFile(join(rootDir, "package.json")),
  );
}
