import { defineAppPlugin, defineHostPlugin } from "archived-sdk/next";
import { schema } from "./wire.mjs";
import { data } from "./preview.mjs";
export { server } from "./preview.mjs";

export function app(capture) {
  return defineAppPlugin({
    remotes: { data },
    apply(ctx) {
      capture(ctx.remote.data.echo);
    },
  });
}
export function worker(stop) {
  return defineHostPlugin({
    contract: { echo: schema },
    apply(ctx) {
      ctx.effect(() => stop);
      return { echo: async (input) => input };
    },
  });
}
