import { Device, Shell } from "@get-bb/plugin";
import { definePlugin } from "@get-bb/plugin/app";
import { TerminalView } from "./src/TerminalView";
import { preloadTerminalModules } from "./src/terminal-modules";

export default definePlugin({
  inject: [Device, Shell],
  apply(ctx) {
    ctx.shell.terminalRenderer.add({
      id: "terminal",
      title: "Terminal",
      description:
        "bb's terminal: colors, links, find in output, and a key bar on touch screens.",
      component: TerminalView,
      preload: preloadTerminalModules,
    });
  },
});
