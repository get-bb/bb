import * as v from "valibot";
import { defineService, event, hook } from "./contract.js";

export const PluginLifecycle = defineService("plugin", {
  install: event(
    v.strictObject({ pluginId: v.pipe(v.string(), v.nonEmpty()) }),
  ),
});

const id = v.pipe(v.string(), v.nonEmpty());
export const ThreadRetention = defineService("threads/retention", {
  beforePurge: hook({
    input: v.strictObject({ threadId: id, projectId: id }),
    output: v.variant("action", [
      v.strictObject({ action: v.literal("wait") }),
      v.strictObject({ action: v.literal("proceed") }),
    ]),
  }),
});
