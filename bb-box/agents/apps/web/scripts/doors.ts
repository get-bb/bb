// Writes src/lib/doors.generated.ts: every operation of Agents' contracts that had a REST door
// on Agents' own server (`doors.http`: a method and a path), with its name. The page's settings
// and panels were written against those doors (`api.get("/users/me")`); in a bb box frame
// there is no such server, and a call is an operation by name through the platform
// (lib/agentsApi.ts finds it here). The contracts are the backend's; only their names and old
// paths are copied, as the catalog copies their shapes. Run from apps/web when a contract's
// door changes:
// `node --experimental-transform-types scripts/doors.ts`.
import { writeFileSync } from "node:fs";
import { readdirSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const agents = fileURLToPath(new URL("../../../", import.meta.url));
const modules = [
  `${agents}packages/plugin/src/core-contracts.ts`,
  ...readdirSync(`${agents}plugins`)
    .map((name) => `${agents}plugins/${name}/contract.ts`)
    .filter((path) => existsSync(path)),
];

type Door = { method: string; path: string };
// Machines' own now (the Machines app adds, removes, answers and chooses them): never called by
// this page, and not served by Agents here. `machines.list` stays: Agents serves it.
const LEFT_TO_MACHINES = new Set([
  "machines.create",
  "machines.delete",
  "machines.answerRequest",
  "machines.setDefault",
  "machines.kinds",
]);
const doors = new Map<string, Door>();
for (const path of modules) {
  const loaded = (await import(pathToFileURL(path).href)) as Record<
    string,
    unknown
  >;
  for (const exported of Object.values(loaded)) {
    if (typeof exported !== "object" || exported === null) continue;
    for (const member of Object.values(exported as Record<string, unknown>)) {
      const op = member as {
        type?: unknown;
        name?: unknown;
        doors?: { http?: Door };
      };
      if (
        op?.type !== "op" ||
        typeof op.name !== "string" ||
        op.doors?.http === undefined
      )
        continue;
      if (LEFT_TO_MACHINES.has(op.name)) continue;
      doors.set(op.name, {
        method: op.doors.http.method,
        path: op.doors.http.path,
      });
    }
  }
}

const rows = [...doors]
  .sort(
    ([, a], [, b]) =>
      a.path.localeCompare(b.path) || a.method.localeCompare(b.method),
  )
  .map(
    ([name, door]) =>
      `  [${JSON.stringify(door.method)}, ${JSON.stringify(door.path)}, ${JSON.stringify(name)}],`,
  );
writeFileSync(
  new URL("../src/lib/doors.generated.ts", import.meta.url),
  `// Written by scripts/doors.ts from Agents' contracts: [method, old REST path, operation].\n` +
    `export const DOORS: ReadonlyArray<readonly [string, string, string]> = [\n${rows.join("\n")}\n];\n`,
);
console.log(`${doors.size} operations with a door`);
