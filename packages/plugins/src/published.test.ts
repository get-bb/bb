import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import * as contract from "bb-plugin-tasks/contract";
import { expect, it } from "vitest";
import manifest from "../package.json" with { type: "json" };

const entries = Object.entries(manifest.exports);
const read = (file: string) =>
  readFile(fileURLToPath(new URL(`../${file}`, import.meta.url)), "utf8");

it.each(entries)("%s needs only its peers", async (_name, entry) => {
  const peers = Object.keys(manifest.peerDependencies);
  for (const file of [entry.default, entry.types])
    for (const [, specifier] of (await read(file)).matchAll(
      /(?:\bfrom |\bimport\(|^import )["']([^"']+)["']/gmu,
    ))
      expect(peers).toContain(specifier);
});

it("has the services of Tasks, and none that only Tasks uses", async () => {
  const published = (await import(
    new URL("../dist/tasks.js", import.meta.url).href
  )) as Record<string, { id: string; members: object }>;
  expect(Object.keys(published).sort()).toEqual(["Tasks", "TasksView"]);
  for (const name of ["Tasks", "TasksView"] as const)
    expect(Object.keys(published[name]!.members)).toEqual(
      Object.keys(contract[name].members),
    );
  expect(await read("dist/tasks.d.ts")).not.toContain("tasks/ui");
});
