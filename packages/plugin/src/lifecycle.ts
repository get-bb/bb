import * as v from "valibot";
import { defineService, event } from "./contract.js";

export const PluginLifecycle = defineService("plugin", {
  install: event(
    v.strictObject({ pluginId: v.pipe(v.string(), v.nonEmpty()) }),
  ),
});
