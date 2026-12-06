/**
 * A TCP proxy that holds every chunk `<ms>` milliseconds each way: a platform on this machine as
 * if it were a round trip of 2 x <ms> away, its socket included (DevTools' network throttling
 * leaves sockets alone). For filmstrips (switch-filmstrip.ts): not a test.
 *
 *   node --experimental-transform-types test/latency-proxy.ts <listen port> <platform port> <ms>
 *
 * Tell the platform it is at the proxy's address (the restyle preview's PREVIEW_URL), as its
 * pages' frames are at addresses it makes from its own.
 */
import { connect, createServer, type Socket } from "node:net";

const [listen, target, ms] = process.argv.slice(2).map(Number);
if (!listen || !target || ms === undefined || Number.isNaN(ms)) {
  console.log(
    "usage: latency-proxy.ts <listen port> <platform port> <ms each way>",
  );
  process.exit(2);
}
createServer((page) => {
  const platform = connect(target!, "127.0.0.1");
  const relay = (from: Socket, to: Socket) =>
    from.on("data", (chunk) => setTimeout(() => to.write(chunk), ms));
  relay(page, platform);
  relay(platform, page);
  const end = () => {
    page.destroy();
    platform.destroy();
  };
  for (const socket of [page, platform]) {
    socket.on("close", end);
    socket.on("error", end);
  }
}).listen(listen!, "127.0.0.1", () =>
  console.log(`127.0.0.1:${listen} -> 127.0.0.1:${target}, ${ms} ms each way`),
);
