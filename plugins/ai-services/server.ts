import { Storage } from "@get-bb/plugin";
import { AiServices } from "@get-bb/plugin/experimental";
import { definePlugin } from "@get-bb/plugin/server";
import { createAiServices } from "./services.js";

const SELECTIONS = "selections";

export default definePlugin({
  inject: [Storage],
  provides: [AiServices],
  async apply(ctx) {
    const { kv } = ctx.storage;
    const provided = ctx.provide(
      AiServices,
      createAiServices({
        log: ctx.log,
        stored: await kv.get(SELECTIONS),
        save: (selections) => kv.set(SELECTIONS, selections),
        changed: () => void provided.emit("changed"),
      }),
    );
  },
});
