import { People, Threads } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { Share } from "./contract";

export default definePlugin({
  inject: [People, Threads],
  provides: [Share],
  apply(ctx) {
    const share = ctx.provide(Share, {});
    // An app entry can't listen to bb's own events, so this passes it on.
    ctx.on("people/changed", () => share.emit("changed", {}));
    ctx.on("threads/interactionPending", () => share.emit("changed", {}));
  },
});
