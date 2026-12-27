import { Background } from "@get-bb/plugin";
import { Lifecycle, ServerAccess } from "@get-bb/plugin/experimental";
import { definePlugin } from "@get-bb/plugin/server";
import { createLocalNetwork } from "./network.js";

const RESCAN_MS = 30_000;

export default definePlugin({
  inject: [Background, Lifecycle, ServerAccess],
  apply(ctx) {
    if (!ctx.lifecycle.experiment("serverRoutes")) return;
    const network = createLocalNetwork({
      listenOn: (addresses) => ctx.serverAccess.listenOn(addresses),
    });
    network.listen();
    ctx.serverAccess.register(network.provider);
    ctx.background.service("watch-addresses", async ({ signal }) => {
      while (!signal.aborted) {
        await network.rescan();
        await sleep(RESCAN_MS, signal);
      }
    });
  },
});

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}
