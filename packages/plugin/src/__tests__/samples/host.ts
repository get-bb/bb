import { definePlugin } from "../../host.js";
import { Awake, Tasks } from "./tasks-api.js";

export const awake = definePlugin({
  provides: [Awake],
  apply(ctx) {
    const worker = ctx.provide(Awake, {
      async setEnabled({ enabled }) {
        await worker.emit("changed", { enabled });
        return { supported: enabled };
      },
    });
  },
});
export const wrong = () =>
  definePlugin({
    // @ts-expect-error Tasks runs on the server
    provides: [Tasks],
    apply() {},
  });
