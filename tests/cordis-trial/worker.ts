import { Context } from "cordis";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { keepAwakeHost } from "./fixtures/keep-awake/host.js";
import { keepAwakeHostContract } from "./fixtures/keep-awake/contract.js";

declare module "cordis" {
  interface Context {
    processHost: Parameters<typeof keepAwakeHost>[1];
    awake: ReturnType<typeof keepAwakeHost>;
  }
}

export function workerEntry(deps: Parameters<typeof keepAwakeHost>[1]) {
  const worker = new Context();
  const lifetime = new AbortController();
  const release = worker.provide("processHost", deps);
  const owner = worker.use({
    inject: ["processHost"],
    apply(ctx) {
      const handlers = keepAwakeHost(
        {
          signal: lifetime.signal,
          effect(setup) {
            ctx.effect(setup);
          },
        },
        ctx.processHost,
      );
      ctx.provide("awake", handlers);
    },
  });
  return experimental_defineHostEntry({
    contract: keepAwakeHostContract,
    handlers: {
      async setEnabled(input, call) {
        await owner;
        call.signal.throwIfAborted();
        lifetime.signal.throwIfAborted();
        const service = worker.get("awake");
        if (!service) throw Error("Worker unavailable");
        return service.setEnabled(input, {
          signal: call.signal,
          retainWorker: call.experimental_retainWorker,
          emitSignal: call.experimental_emitSignal,
          watch: call.experimental_watch,
        });
      },
    },
    async dispose() {
      lifetime.abort();
      await owner.dispose();
      await release();
    },
  });
}
