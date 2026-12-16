import { it, expect } from "vitest";
import type { PluginServiceContract } from "@bb/domain/plugin-service-contract";
import {
  recordService,
  readCatalog,
  compareCatalog,
} from "../scripts/contract-catalog.js";

const name = "@example/tasks#Tasks";
const get = {
  kind: "state",
  user: true,
  schema: { id: { type: "string" }, output: { type: "string" } },
} as const;
const tasks: PluginServiceContract = {
  id: "tasks",
  runtime: "server",
  version: "1.0.0",
  members: { get },
};
const entry = (
  changes: Partial<PluginServiceContract> = {},
  range = "^" + (changes.version ?? "1.0.0"),
) => ({
  [name]: recordService({ ...tasks, ...changes }, range),
});
const baseline = readCatalog(JSON.stringify(entry()));
const extra = {
  ...tasks.members,
  changed: { kind: "event", schema: { input: { type: "string" } } },
} as const;

it("uses canonical schema order and checks both entry validity and requirement ranges", () => {
  const reordered = entry({
    members: {
      get: {
        ...get,
        schema: { output: { type: "string" }, id: { type: "string" } },
      },
    },
  });
  expect(compareCatalog(baseline, reordered)).toEqual([]);
  expect(() => entry({}, "^2")).toThrow("Invalid requirement");
  expect(() => readCatalog("{}")).toThrow("non-empty");
  expect(compareCatalog(baseline, entry({}, ">=1"))).toContainEqual(
    expect.stringContaining("range changed"),
  );
});

it("rejects drift in kind, ID, input, output, exposure, removals and runtime even after a minor bump", () => {
  const variants: PluginServiceContract["members"][] = [
    { get: { ...get, kind: "method" } },
    { get: { ...get, schema: { output: { type: "string" } } } },
    { get: { ...get, schema: { ...get.schema, input: { type: "number" } } } },
    { get: { ...get, schema: { ...get.schema, output: { type: "number" } } } },
    { get: { kind: "state", schema: get.schema } },
    { changed: extra.changed },
  ];
  for (const members of variants) {
    for (const version of ["1.0.0", "1.1.0"])
      expect(
        compareCatalog(baseline, entry({ members, version })),
      ).toContainEqual(expect.stringContaining("requires a contract major"));
    expect(
      compareCatalog(baseline, entry({ members, version: "2.0.0" })),
    ).toEqual([]);
  }
  const host = entry({
    runtime: "host",
    members: { get: { kind: "state", schema: get.schema } },
  });
  expect(compareCatalog(baseline, host)).toContainEqual(
    expect.stringContaining("runtime change"),
  );
});

it("allows additive minors, not a patched-in member or a silent export rename", () => {
  expect(
    compareCatalog(baseline, entry({ members: extra, version: "1.0.1" })),
  ).toContainEqual(expect.stringContaining("requires a contract minor"));
  expect(
    compareCatalog(baseline, entry({ members: extra, version: "1.1.0" })),
  ).toEqual([]);
  expect(compareCatalog(baseline, entry({ version: "0.9.0" }))).toContainEqual(
    expect.stringContaining("went backwards"),
  );
  expect(compareCatalog(baseline, {})).toContainEqual(
    expect.stringContaining("retirement"),
  );
  expect(
    compareCatalog(baseline, entry({ id: "new-tasks", version: "2.0.0" })),
  ).toContainEqual(expect.stringContaining("retirement"));
});
