import { it, expect } from "vitest";
import {
  checkAdoptionAssignments,
  compareCoverage,
  compareEntries,
  compareSurface,
} from "./limits.mjs";

it("keeps earlier mappings and evidence even if aggregate counts do not change", () => {
  const mapped = {
    availability: "available",
    implementation: "shared",
    tests: ["one.test.ts", "two.test.ts"],
  };
  const partial = {
    availability: "partial",
    implementation: "adapter",
    tests: ["two.test.ts"],
  };
  const groups = [
    { ...mapped, entries: [["method bb.a", "ctx.a"]] },
    { ...partial, entries: [["method bb.b", "ctx.b"]] },
    { entries: ["property bb.id"], availability: "unchanged" },
  ];
  expect(
    compareCoverage(groups, [
      { ...mapped, key: "method bb.a", target: "ctx.replacement" },
      { ...mapped, key: "method bb.b" },
      { key: "property bb.id" },
    ]),
  ).toEqual([]);
  expect(
    compareCoverage(groups, [
      { ...partial, key: "method bb.a" },
      { ...mapped, key: "method bb.b" },
    ]),
  ).toEqual([
    "Lost coverage: method bb.a (available -> partial)",
    "Lost shared implementation: method bb.a",
    "Lost test link: method bb.a -> one.test.ts",
    "Removed stable declaration: property bb.id",
  ]);
  expect(
    compareCoverage(groups.slice(1, 2), [
      { key: "method bb.b", availability: "unmapped", tests: partial.tests },
    ]),
  ).toEqual(["Lost coverage: method bb.b (partial -> unmapped)"]);
});

it("tracks stock runtimes independently of file paths, generation and core routing", () => {
  const entries = [
    { package: "a", runtime: "app", path: "one.ts" },
    {
      package: "a",
      runtime: "server",
      path: "two.ts",
      kind: "context-preview.1",
    },
  ];
  expect(() => checkAdoptionAssignments({}, [entries[0], entries[0]])).toThrow(
    "Duplicate stock",
  );
  const assignments = { "BB-1": ["a:server", "a:app"] };
  expect(checkAdoptionAssignments(assignments, entries)).toEqual([]);
  expect(
    checkAdoptionAssignments(assignments, [
      { ...entries[0], path: "new.ts" },
      entries[1],
    ]),
  ).toEqual([]);
  expect(
    checkAdoptionAssignments(
      { "BB-1": ["a:server"], "BB-2": ["a:server", "a:host"] },
      entries,
    ),
  ).toEqual([
    "Duplicate adoption entry: a:server",
    "Stale adoption entry: a:host (BB-2)",
    "Missing adoption task: a:app",
  ]);
  expect(() => checkAdoptionAssignments({ "BB-1": [] }, entries)).toThrow(
    "Invalid adoption task",
  );
  expect(() =>
    checkAdoptionAssignments({ pending: ["a:server"] }, entries),
  ).toThrow("Invalid adoption task");
});

it("tracks adoption by package and runtime and blocks grant swaps, not entry file moves", () => {
  const server = {
    package: "sample",
    runtime: "server",
    kind: "context-preview.1",
    path: "server.ts",
    usesLegacy: false,
  };
  const app = { ...server, runtime: "app", path: "app.ts", usesLegacy: true };
  const host = {
    ...server,
    runtime: "host",
    path: "worker.ts",
    kind: "legacy",
  };
  const base = [server, app, host];
  expect(
    compareEntries(base, [
      { ...server, path: "src/index.ts" },
      { ...app, usesLegacy: false },
      host,
    ]),
  ).toEqual([]);
  expect(
    compareEntries(base, [
      { ...server, usesLegacy: true },
      { ...app, usesLegacy: false },
      host,
    ]),
  ).toEqual(["New legacy grant: server.ts"]);
  expect(
    compareEntries(base, [
      { ...server, kind: "legacy" },
      { ...host, kind: "context-preview.1", usesLegacy: true },
    ]),
  ).toEqual([
    "Lost Next entry: sample:server (server.ts)",
    "Lost Next entry: sample:app (app.ts)",
    "New legacy grant: worker.ts",
  ]);
  expect(
    compareEntries(
      [],
      [
        { ...server, usesLegacy: null },
        { ...app, kind: "review" },
      ],
    ),
  ).toEqual([
    "Cannot verify grants: server.ts",
    "Cannot verify grants: app.ts",
  ]);
});

it("checks exact exports and entry bytes rather than a total export count", () => {
  const limits = { "./next": { maxBytes: 10, values: ["one"] } };
  const value = { kind: "value", name: "./next#one" };
  expect(
    compareSurface(limits, new Map([["./next", 10]]), [
      value,
      { kind: "type", name: "./next#Type" },
    ]),
  ).toEqual([]);
  expect(
    compareSurface(
      limits,
      new Map([
        ["./next", 11],
        ["./next/new", 1],
      ]),
      [{ ...value, name: "./next#two" }],
    ),
  ).toEqual([
    "./next runtime bytes: 11 > 10",
    "Missing Next value: ./next#one",
    "Unbudgeted Next entry: ./next/new",
    "New Next value: ./next#two",
  ]);
});
