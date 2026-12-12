import { Context, Inject, type Component } from "cordis";
import type { PluginKvStorage } from "@get-bb/plugin-sdk";
import type { Decisions } from "./retry.js";

export function retrySlot(server: Context, storage: PluginKvStorage) {
  let live: ReturnType<typeof prepare> | undefined;
  let revision = 0;
  let closed = false;
  const forward = server.on("turn/failed", async (event) => {
    await live?.owner.parallel("turn/failed", event);
  });
  function prepare(plugin: Component.Function<void> | Component.Object<void>) {
    const owner = new Context();
    const epoch = ++revision;
    const requested = Inject.resolve(plugin.inject);
    const release = Object.hasOwn(requested, "kv")
      ? owner.provide("kv", storage)
      : undefined;
    const events = owner.on("retry/changed", (key) => {
      if (live?.epoch === epoch) server.emit("retry/changed", key);
    });
    const generation = owner.use(plugin);
    const label = Symbol("decisions");
    const scope = server.isolate("decisions", label);
    function check() {
      if (live?.epoch !== epoch) throw Error("Stale decision service");
    }
    let revoke: (() => Promise<void>) | undefined;
    return {
      owner,
      epoch,
      generation,
      commit(service: Decisions) {
        revoke = scope.provide("decisions", {
          async read(input) {
            check();
            const result = await service.read(input);
            check();
            return result;
          },
        });
        server[Context.isolate].decisions = label;
      },
      async dispose() {
        events();
        await revoke?.();
        await generation.dispose();
        await release?.();
      },
    };
  }
  return {
    async replace(plugin: Parameters<typeof prepare>[0]) {
      if (closed) throw Error("Decision slot closed");
      const candidate = prepare(plugin);
      try {
        await candidate.generation;
        const service = candidate.owner.get("decisions");
        if (!candidate.generation.isReady || !service)
          throw Error("Incomplete decision provider");
        if (revision !== candidate.epoch) throw Error("Superseded replacement");
        candidate.commit(service);
      } catch (error) {
        await candidate.dispose();
        throw error;
      }
      const previous = live;
      live = candidate;
      server.reflect.notify(["decisions"]);
      await previous?.dispose();
    },
    async dispose() {
      closed = true;
      revision++;
      forward();
      const current = live;
      live = undefined;
      await current?.dispose();
    },
  };
}
