import { definePlugin } from "@get-bb/plugin/server";
import {
  inputServices,
  workflowInputs,
} from "@bb/plugin-pilots/workflow-inputs";

export default definePlugin({
  inject: inputServices,
  apply(ctx) {
    const observe: unknown = Reflect.get(globalThis, "__bbWorkflowInputs");
    if (typeof observe !== "function") throw Error("Missing test observer");
    const inputs = workflowInputs(ctx);
    ctx.effect(() => {
      observe(inputs.prepare, inputs);
    });
  },
});
