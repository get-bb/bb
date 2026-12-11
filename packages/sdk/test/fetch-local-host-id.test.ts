import { createServer, type Socket } from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { fetchLocalHostId } from "../src/node.js";

const sockets = new Set<Socket>();
const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await Promise.all(closers.splice(0).map((close) => close()));
});

it("gives up on a host daemon that accepts the connection but never answers", async () => {
  const server = createServer((socket) => {
    sockets.add(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  );
  const { port } = server.address() as AddressInfo;

  const startedAt = Date.now();
  const hostId = await fetchLocalHostId({
    hostDaemonUrl: `http://127.0.0.1:${port}`,
    timeoutMs: 200,
  });

  expect(hostId).toBeNull();
  expect(Date.now() - startedAt).toBeLessThan(2_000);
});
