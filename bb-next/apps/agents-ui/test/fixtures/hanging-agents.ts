// Run the real Agents entry point, replacing only its model choice for this test process.
// Its store, worker, watchdog, publishing and API are unchanged.
import { registerHooks } from "node:module";

const main = new URL("../../../agents/src/main.ts", import.meta.url).href;
const model = new URL("../../../agents/test/fixtures/hanging-model.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === main && specifier === "./model.ts") {
      return {
        url: `data:text/javascript,${encodeURIComponent(`export { hangingModel as chooseModel } from ${JSON.stringify(model)};`)}`,
        shortCircuit: true,
      };
    }
    return next(specifier, context);
  },
});
await import(main);
