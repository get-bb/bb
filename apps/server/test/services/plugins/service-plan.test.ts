import { describe, expect, it } from "vitest";
import type { PluginServiceContract } from "@bb/domain/plugin-service-contract";
import { readServiceEntry } from "../../../src/services/plugins/service-contracts.js";
import {
  planServices,
  serviceTransition,
} from "../../../src/services/plugins/service-plan.js";

const coreNames = new Set(["threads"]);
function contract(id: string): PluginServiceContract {
  return {
    id,
    version: "2.0.0",
    runtime: "server",
    members: { read: { kind: "method", schema: {} } },
  };
}
const need = (id: string) => ({ contract: contract(id), range: "^2" });
function entry(
  pluginId: string,
  provides: string[],
  inject: string[] = [],
  optional: string[] = [],
) {
  return readServiceEntry(
    {
      format: 1,
      provides: provides.map(contract),
      inject: inject.map(need),
      optional: optional.map(need),
    },
    {
      pluginId,
      runtime: "server",
      coreNames,
      allowedCore: pluginId === "builtin" ? coreNames : undefined,
    },
  );
}
const builtIn = entry("builtin", ["threads"]);
const a = entry("a", ["tasks"], ["threads"]);
const b = entry("renamed-b", ["tasks"], ["threads"]);
const left = entry("left", ["links"], ["tasks"]);
const right = entry("right", ["labels"], ["tasks"]);
const leaf = entry("leaf", [], ["links", "labels"]);
const follower = entry("follower", [], [], ["tasks"]);
const diamond = [a, b, left, right, leaf, builtIn, follower];
const choose = (selected: string) => new Map([["tasks", { selected }]]);

describe("required service graph", () => {
  it("plans a provider switch once per dependent, leaving core and optional followers alone", () => {
    const live = planServices(diamond, choose("a"));
    const draft = planServices([...diamond].reverse(), choose("renamed-b"));
    expect(live.active.get("a")?.get("threads")).toBe("builtin");
    expect(live.active.get("left")?.get("tasks")).toBe("a");
    expect(live.active.has("renamed-b")).toBe(false);
    expect(draft.active.get("left")?.get("tasks")).toBe("renamed-b");
    expect(serviceTransition(live, draft)).toEqual({
      prepare: ["renamed-b", "right", "left", "leaf"],
      retire: ["leaf", "left", "right", "a"],
    });
    expect(serviceTransition(live, live, ["right", "left", "a"])).toEqual(
      serviceTransition(live, live, ["left", "a", "right"]),
    );
    expect(serviceTransition(live, live, ["left", "a", "right"])).toEqual({
      prepare: ["a", "right", "left", "leaf"],
      retire: ["leaf", "left", "right", "a"],
    });
    expect(
      serviceTransition(
        live,
        planServices([...diamond].reverse(), choose("a")),
      ),
    ).toEqual({ prepare: [], retire: [] });
  });
  it("propagates missing dependencies, then recovers without requiring optional services", () => {
    const live = planServices(diamond, choose("a"));
    const offline = planServices(
      diamond.filter((row) => row !== builtIn),
      choose("a"),
    );
    expect([...offline.active.keys()]).toEqual(["follower"]);
    expect(offline.waiting.get("leaf")).toContain("Missing service: threads");
    const order = ["leaf", "left", "right", "a", "builtin"];
    expect(serviceTransition(live, offline)).toEqual({
      prepare: [],
      retire: order,
    });
    expect(serviceTransition(offline, live)).toEqual({
      prepare: [...order].reverse(),
      retire: [],
    });
    expect(planServices(diamond).waiting.get("leaf")).toContain(
      "Choose a provider for tasks",
    );
    expect(planServices(diamond, choose("gone")).waiting.get("left")).toContain(
      "Missing selected provider",
    );
  });
  it("rejects a cycle only through selected, required bindings and leaves the prior plan intact", () => {
    const cyclic = entry("cycle", ["tasks"], ["links"]);
    const entries = [builtIn, a, cyclic, left];
    const live = planServices(entries, choose("a"));
    expect(() => planServices(entries, choose("cycle"))).toThrow(
      "cycle -> left -> cycle",
    );
    expect(live.active.get("left")?.get("tasks")).toBe("a");
    expect(() => planServices([a, entry("a", [])])).toThrow(
      "Duplicate installed entry",
    );
    expect(
      planServices([entry("maybe", ["tasks"], [], ["links"]), left]).active
        .size,
    ).toBe(2);
  });
  it("tracks contract changes even when both provider installations remain active", () => {
    const entries = [
      entry("one", ["tasks", "one"]),
      entry("two", ["tasks", "two"]),
      left,
      entry("unrelated", [], ["one"]),
    ];
    const before = planServices(entries, choose("one"));
    const after = planServices(entries, choose("two"));
    expect(serviceTransition(before, after)).toEqual({
      prepare: ["left"],
      retire: ["left"],
    });
  });
});
