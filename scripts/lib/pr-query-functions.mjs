import { execFileSync } from "node:child_process";

const DATA_FILE = /^packages\/db\/src\/data\/[^/]+\.ts$/u;

export function changedQueryFiles(base) {
  return execFileSync(
    "git",
    [
      "diff",
      "--name-only",
      "--diff-filter=AMR",
      "-z",
      base,
      "HEAD",
      "--",
      "packages/db/src/data",
    ],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  )
    .split("\0")
    .filter((file) => file.endsWith(".ts"));
}

export function untestedChangedQueryFunctions({
  changedFiles,
  queryFunctions,
  executedRows,
}) {
  const changed = new Set(changedFiles.filter((file) => DATA_FILE.test(file)));
  const executed = new Set(
    executedRows.flatMap((row) =>
      row.kind === "executed" ? row.functions : [],
    ),
  );
  return queryFunctions.filter(
    (name) => changed.has(name.split("#")[0]) && !executed.has(name),
  );
}
