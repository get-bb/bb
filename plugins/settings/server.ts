import { Hosts, Projects, System, Threads } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/server";
import { isSettingsChange, Settings } from "./contract";

export default definePlugin({
  inject: [Hosts, Projects, System, Threads],
  provides: [Settings],
  apply(ctx) {
    const settings = ctx.provide(Settings, {});
    const tell = (all: readonly string[]) => {
      const changes = all.filter(isSettingsChange);
      if (changes.length > 0) void settings.emit("changed", { changes });
    };
    ctx.on("system/changed", ({ changes }) => tell(changes));
    ctx.on("projects/changed", ({ changes }) => tell(changes));
    ctx.on("threads/changed", ({ changes }) => tell(changes));
    ctx.on("hosts/changed", (change) => {
      if ("changes" in change) tell(change.changes);
    });
  },
});
