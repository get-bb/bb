import { definePlugin } from "@get-bb/plugin/server";
import { Threads } from "@get-bb/plugin/threads";
export default definePlugin({
  inject: [Threads],
  apply(ctx) {
    const capture: unknown = Reflect.get(globalThis, "__bbThreadChildren");
    if (typeof capture !== "function") throw Error("Missing observer");
    const events: unknown[] = [];
    ctx.on("threads/settled", (event) => {
      events.push(event);
    });
    ctx.effect(() => {
      capture(ctx.pluginId, ctx.threads, events);
    });
  },
});
