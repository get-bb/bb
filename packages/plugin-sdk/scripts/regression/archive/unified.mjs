import { definePlugin } from "archived-sdk/next";
import { schema } from "./wire.mjs";
import { data } from "./preview.mjs";
export { server } from "./preview.mjs";

export function app(capture) {
  return definePlugin({
    runtime: "app",
    inject: [data],
    apply(ctx) {
      capture(ctx.data.echo);
    },
  });
}
export function worker(stop) {
  return definePlugin({
    runtime: "host",
    contract: { echo: schema },
    apply(ctx) {
      ctx.effect(() => stop);
      return { echo: async (input) => input };
    },
  });
}
