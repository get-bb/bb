import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { publishedMember } from "../../plugin-sdk/src/internal/graph-runtime.ts";
import { versionProblems } from "../../../scripts/service-versions.mjs";

const root = resolve(import.meta.dirname, "../../..");
const saved = resolve(root, "scripts/service-versions.json");
const update =
  "Then run UPDATE_SERVICE_VERSIONS=1 pnpm exec turbo run test --filter=@bb/scripts -- service-versions";

async function currentVersions() {
  const found = {};
  for (const plugin of readdirSync(resolve(root, "plugins")).sort()) {
    const directory = resolve(root, "plugins", plugin);
    let manifest;
    try {
      manifest = JSON.parse(
        readFileSync(resolve(directory, "package.json"), "utf8"),
      );
    } catch {
      continue;
    }
    for (const path of new Set(Object.values(manifest.exports ?? {}))) {
      if (!path.endsWith(".ts") || path.includes("*")) continue;
      const source = resolve(directory, path);
      if (!readFileSync(source, "utf8").includes("defineService")) continue;
      for (const service of Object.values(await import(source))) {
        if (service?.on === undefined || service.version === undefined)
          continue;
        found[service.id] = {
          version: service.version,
          members: Object.fromEntries(
            Object.entries(service.members)
              .sort(([a], [b]) => (a < b ? -1 : 1))
              .map(([name, member]) => [name, describeMember(member)]),
          ),
        };
      }
    }
  }
  return found;
}

function describeMember(member) {
  const shape = JSON.stringify(
    member.kind === "slot" || member.kind === "local"
      ? [member.replaceable !== undefined, member.carriesData === true]
      : [member.id !== undefined, publishedMember(member)],
  );
  return `${member.kind} ${createHash("sha256").update(shape).digest("hex").slice(0, 12)}`;
}

it("raises the version of a bundled service that changed", async () => {
  const before = JSON.parse(readFileSync(saved, "utf8"));
  const after = await currentVersions();
  expect(versionProblems(before, after), update).toEqual([]);
  if (process.env.UPDATE_SERVICE_VERSIONS)
    writeFileSync(saved, `${JSON.stringify(after, null, 2)}\n`);
  else expect(after, update).toEqual(before);
});

it("asks for the version that the change needs", () => {
  const at = (version, members) => ({ tasks: { version, members } });
  const old = at("1.2", { list: "state a", add: "method b" });
  expect(versionProblems(old, old)).toEqual([]);
  expect(
    versionProblems(old, at("1.2", { ...old.tasks.members, get: "state c" })),
  ).toEqual([expect.stringContaining('Set the version to "1.3"')]);
  expect(
    versionProblems(old, at("1.3", { ...old.tasks.members, get: "state c" })),
  ).toEqual([]);
  expect(versionProblems(old, at("1.3", { list: "state a" }))).toEqual([
    'tasks 1.3 no longer has add. Set the version to "2.0".',
  ]);
  expect(versionProblems(old, at("2.0", { list: "state a" }))).toEqual([]);
  expect(
    versionProblems(at("0.2", { a: "state a" }), at("0.3", { b: "state b" })),
  ).toEqual([]);
});
