import { definePlugin } from "@get-bb/plugin-sdk/next";
import { prepareWorkflowSource } from "../../../plugins/workflows/src/workflow-input.js";
export default definePlugin({
  inject: ["providers", "legacy"],
  apply(ctx) {
    const observe: unknown = Reflect.get(globalThis, "__bbWorkflowInputs");
    if (typeof observe !== "function") throw Error("Missing test observer");
    observe(prepareWorkflowSource.bind(undefined, ctx.legacy, ctx.providers));
  },
});
