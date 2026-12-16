import { runInNewContext } from "node:vm";
import { build } from "esbuild";
import { it, expect } from "vitest";
import type { ServiceSource } from "../src/index.js";

it("selects and withdraws app implementations with no Node runtime", async () => {
  const result = await build({
    entryPoints: [import.meta.dirname + "/../src/index.ts"],
    write: false,
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "browser",
    target: "es2022",
  });
  const { ServiceGraph, readServiceEntry } = runInNewContext(
    result.outputFiles[0].text + ";browser",
    {
      AbortController,
      AbortSignal,
      TextEncoder,
      TextDecoder,
    },
  ) as typeof import("../src/index.js");
  const errors: unknown[] = [];
  const graph = new ServiceGraph((_, error) => errors.push(error));
  const service = {
    id: "tasks/view",
    version: "1.0.0",
    runtime: "app",
    members: { name: { kind: "local", schema: {} } },
  };
  function source(
    pluginId: string,
    provider: boolean,
    apply: ServiceSource["apply"],
  ): ServiceSource {
    const provides = provider ? [service] : [];
    const inject = provider ? [] : [{ contract: service, range: "^1" }];
    return {
      ...readServiceEntry(
        { format: 1, provides, inject, optional: [] },
        { pluginId, runtime: "app", coreNames: new Set() },
      ),
      apply,
    };
  }
  const provider = (pluginId: string) =>
    source(pluginId, true, (ctx) =>
      ctx.provide(service.id, { name: () => pluginId }),
    );
  const effects: string[] = [];
  let read!: () => unknown;
  const viewer = source("viewer", false, (ctx) => {
    const { name } = ctx.get(service.id);
    if (name() === "broken") throw Error("refused");
    ctx.effect(() => {
      read = name;
      effects.push("start " + String(name()));
      return () => {
        effects.push("stop");
      };
    });
  });
  await graph.install(viewer, provider("a"), provider("b"), provider("broken"));
  expect(effects).toEqual([]);
  await graph.select(service.id, "a");
  const prior = read;
  await expect(graph.select(service.id, "broken")).rejects.toThrow("refused");
  expect(read).toBe(prior);
  expect(prior()).toBe("a");
  await graph.select(service.id, "b");
  expect(prior).toThrow();
  expect(read()).toBe("b");
  await graph.stop();
  expect(read).toThrow();
  expect(effects).toEqual(["start a", "start b", "stop", "stop"]);
  expect(errors).toEqual([]);
});
