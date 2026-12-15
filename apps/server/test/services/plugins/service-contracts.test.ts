import { describe, it, expect } from "vitest";
import type { PluginServiceContract } from "@bb/domain/plugin-service-contract";
import {
  readServiceEntry,
  selectServiceProvider,
  serviceIncompatibility,
} from "../../../src/services/plugins/service-contracts.js";

const tasks: PluginServiceContract = {
  id: "tasks",
  runtime: "server",
  version: "2.0.0",
  members: {
    get: {
      kind: "state",
      schema: { id: { type: "string" }, output: { type: "object" } },
    },
  },
};
const request = { contract: tasks, range: "^2" };
const origin = {
  pluginId: "consumer",
  runtime: "server",
  coreNames: new Set(["threads", "storage"]),
} as const;
const empty = { format: 1, provides: [], inject: [], optional: [] };
const consumer = readServiceEntry({ ...empty, inject: [request] }, origin);
function provider(pluginId: string, contract = tasks) {
  return readServiceEntry(
    { ...empty, provides: [contract] },
    { ...origin, pluginId },
  );
}

describe("service admission", () => {
  it("does not infer grants or reserved core rights from a package, ID or declaration", () => {
    const threads = { ...tasks, id: "threads" };
    const claimed = { ...empty, provides: [threads] };
    expect(() => provider("bb--threads", threads)).toThrow(
      "Reserved core service: threads",
    );
    expect(() => provider("copy", { ...threads, id: "threads/view" })).toThrow(
      "Reserved core service",
    );
    expect(() =>
      readServiceEntry({ ...claimed, allowedCore: ["threads"] }, origin),
    ).toThrow();
    const trusted = { ...origin, allowedCore: new Set(["threads"]) };
    expect(readServiceEntry(claimed, trusted).pluginId).toBe("consumer");
    expect(() =>
      readServiceEntry(
        { ...claimed, provides: [{ ...threads, id: "threads/view" }] },
        trusted,
      ),
    ).toThrow("Reserved core service");
    expect(() => provider("copy", { ...tasks, runtime: "app" })).toThrow(
      "Cannot provide tasks on server",
    );
  });

  it("rejects ambiguous names across required, optional and provided declarations", () => {
    expect(() =>
      readServiceEntry(
        { ...empty, inject: [request], optional: [request] },
        origin,
      ),
    ).toThrow("Conflicting service");
    expect(() =>
      readServiceEntry(
        {
          ...empty,
          provides: [{ ...tasks, id: "tasks/view" }],
          inject: [{ ...request, contract: { ...tasks, id: "tasks-view" } }],
        },
        origin,
      ),
    ).toThrow("both use tasksView");
    for (const id of [
      "plugin-id",
      "inject",
      "then",
      "constructor",
      "core-deps",
    ])
      expect(() => provider("copy", { ...tasks, id })).toThrow(
        "Reserved Context name",
      );
    for (const id of [
      "",
      ":tasks",
      "tasks:read",
      "tasks//view",
      "tasks/",
      "Tasks",
    ])
      expect(() => provider("copy", { ...tasks, id })).toThrow();
  });

  it("rejects malformed, empty and self-contradictory build declarations", () => {
    for (const range of ["", " ", "nonsense", "^1"]) {
      expect(() =>
        readServiceEntry(
          { ...empty, inject: [{ contract: tasks, range }] },
          origin,
        ),
      ).toThrow();
    }
    for (const version of ["v2.0.0", "2", "^2", "2.0.0 "])
      expect(() => provider("copy", { ...tasks, version })).toThrow(
        "Invalid contract version",
      );
    for (const invalid of [
      { format: 2 },
      { provides: [{ ...tasks, members: {} }] },
      { provides: [{ ...tasks, members: { then: tasks.members.get } }] },
      { provides: [{ ...tasks, pluginId: "fake" }] },
    ])
      expect(() =>
        readServiceEntry({ ...empty, ...invalid }, origin),
      ).toThrow();
  });
});

describe("single-provider selection", () => {
  const a = provider("acme");
  const b = provider("original");
  const selected = {
    status: "selected",
    providerId: "original",
    standby: ["acme"],
  };
  it("keeps a choice or default, never an install-order winner", () => {
    for (const entries of [
      [a, b, consumer],
      [consumer, b, a],
    ]) {
      expect(selectServiceProvider("tasks", entries)).toEqual({
        status: "waiting",
        reason: "Choose a provider for tasks: acme, original",
      });
      expect(
        selectServiceProvider("tasks", entries, {
          defaultProvider: "original",
        }),
      ).toEqual(selected);
      expect(
        selectServiceProvider("tasks", entries, {
          selected: "original",
          defaultProvider: "acme",
        }),
      ).toEqual(selected);
    }
    expect(() => selectServiceProvider("tasks", [a, a])).toThrow(
      "Duplicate installed provider",
    );
  });
  it("rejects conflicting definitions of one version even before a reader is installed", () => {
    const conflicting = provider("copy", {
      ...tasks,
      members: { put: { kind: "method", schema: {} } },
    });
    for (const entries of [
      [a, conflicting],
      [conflicting, a],
    ])
      expect(() =>
        selectServiceProvider("tasks", entries, { selected: "acme" }),
      ).toThrow("Conflicting declarations for tasks 2.0.0");
  });
  it("reports absent or incompatible selections without silently rerouting", () => {
    const v1 = provider("old", { ...tasks, version: "1.4.0" });
    expect(selectServiceProvider("tasks", [consumer])).toEqual({
      status: "waiting",
      reason: "Missing service: tasks",
    });
    expect(
      selectServiceProvider("tasks", [consumer, a], { selected: "old" }),
    ).toEqual({
      status: "waiting",
      reason: "Missing selected provider for tasks: old",
    });
    expect(
      selectServiceProvider("tasks", [consumer, v1, a], { selected: "old" }),
    ).toEqual({ status: "waiting", reason: "needs tasks ^2, found 1.4.0" });
    expect(selectServiceProvider("tasks", [consumer, v1, a])).toEqual({
      status: "selected",
      providerId: "acme",
      standby: [],
    });
  });

  it("checks all required consumers, not optional followers or just the first consumer", () => {
    const newer = {
      ...request,
      contract: { ...tasks, version: "2.1.0" },
      range: "^2.1",
    };
    const minimum = readServiceEntry(
      { ...empty, inject: [newer] },
      { ...origin, pluginId: "recent" },
    );
    const optional = readServiceEntry(
      { ...empty, optional: [newer] },
      { ...origin, pluginId: "extra" },
    );
    expect(selectServiceProvider("tasks", [consumer, a, minimum])).toEqual({
      status: "waiting",
      reason: "acme: needs tasks ^2.1, found 2.0.0",
    });
    expect(selectServiceProvider("tasks", [consumer, a, optional]).status).toBe(
      "selected",
    );
    expect(serviceIncompatibility(newer, tasks)).toContain("needs tasks ^2.1");
  });

  it("matches exported data, not object identity, and checks signatures beyond semver", () => {
    expect(
      serviceIncompatibility(request, structuredClone(tasks)),
    ).toBeUndefined();
    expect(
      serviceIncompatibility(request, { ...tasks, runtime: "host" }),
    ).toContain("on server");
    expect(
      serviceIncompatibility(
        { ...request, range: "*" },
        { ...tasks, version: "3.0.0" },
      ),
    ).toContain("found 3.0.0");
    expect(
      serviceIncompatibility(request, { ...tasks, version: "2.1.0-beta.1" }),
    ).toContain("found 2.1.0-beta.1");
    const members = {
      ...tasks.members,
      create: { kind: "method", schema: {} },
    } as const;
    expect(serviceIncompatibility(request, { ...tasks, members })).toContain(
      "conflicting declarations",
    );
    expect(
      serviceIncompatibility(request, { ...tasks, members, version: "2.1.0" }),
    ).toBeUndefined();
    for (const get of [
      { kind: "method" as const, schema: tasks.members.get!.schema },
      { kind: "state" as const, schema: { output: { type: "string" } } },
    ])
      expect(
        serviceIncompatibility(request, {
          ...tasks,
          version: "2.1.0",
          members: { get },
        }),
      ).toContain("incompatible member tasks/get");
  });
});
