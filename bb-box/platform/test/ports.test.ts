/**
 * The tests' own ports (test/platform.ts): a block a test holds, while its platform is down, is
 * passed over by every other start, in any process; and a start that asks for that port waits
 * its turn. A browser suite's engines are files of their own, at once, and each restarts a
 * platform on its block. Each part holds a port as another test would: the first, two ports of
 * its own; the second, one of the tests' blocks for a moment, so the files running beside this
 * one are not kept waiting.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import {
  appsDir,
  cleanUp,
  freeStartPort,
  portBase,
  startPlatform,
} from "./platform.ts";

afterAll(cleanUp);

/** A ticket for a port, as a test of another process (this one's parent, which is running) takes. */
const holdAsAnother = (port: number) => {
  const queue = join(tmpdir(), `bb-box-test-port-${port}`);
  mkdirSync(queue, { recursive: true });
  const ticket = join(
    queue,
    `${String(Date.now() - 1000).padStart(15, "0")}-${process.ppid}-test`,
  );
  writeFileSync(ticket, "");
  return () => rmSync(ticket, { force: true });
};

const free = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });

/** Two ports the kernel gives, which no test's platform starts on, to be blocks of this test's own. */
const twoPorts = async () => {
  const servers = [createServer(), createServer()];
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
    ),
  );
  const ports = servers.map((server) => (server.address() as AddressInfo).port);
  await Promise.all(
    servers.map((server) => new Promise((resolve) => server.close(resolve))),
  );
  return ports as [number, number];
};

test("a block another test holds is passed over, though nothing listens on it", async () => {
  // Blocks of its own: the tests' blocks are taken and let go all the time by the files running
  // beside this one (and other suites' platforms), so that nothing listens on one now says
  // nothing of whether a platform is about to start there, or which is held.
  const [held, other] = await twoPorts();
  const release = holdAsAnother(held);
  const picked = new Set<number | undefined>();
  let unused = 0;
  try {
    for (let i = 0; i < 100; i++) {
      // A round counts only if nothing listens on it: a port in use is passed over anyway.
      if (await free(held)) unused++;
      picked.add(
        await freeStartPort(undefined, Date.now() + 1000, [held, other]),
      );
    }
  } finally {
    release();
  }
  expect(unused).toBeGreaterThan(50);
  expect(picked.has(held)).toBe(false);
  expect(picked.has(other)).toBe(true);
  // Let go, it is taken like any other: the hold was all that kept it.
  expect(await freeStartPort(undefined, Date.now() + 5000, [held])).toBe(held);
});

test("a start that asks for a port another test holds waits its turn", async () => {
  // A reserved listener slot, no apps: never wait for an unrelated live workspace.
  const port = portBase + 58;
  const release = holdAsAnother(port);
  const asked = Date.now();
  setTimeout(release, 1500);
  const platform = await startPlatform({ port, apps: appsDir() });
  expect(Date.now() - asked).toBeGreaterThanOrEqual(1500);
  expect(platform.port).toBe(port);
  await platform.stop();
});

test("a platform with more backends at once than a block has ports is given the block after it too: no other platform starts there while it runs", async () => {
  const platform = await startPlatform({ wide: true, apps: appsDir() });
  const next = platform.port + 6;
  expect(await free(next)).toBe(false);
  expect(
    await freeStartPort(undefined, Date.now() + 1000, [next]),
  ).toBeUndefined();
  // And one that needs two blocks itself does not take the block before it, whose second this is.
  expect(
    await freeStartPort(
      undefined,
      Date.now() + 1000,
      [platform.port - 6, platform.port],
      true,
    ),
  ).toBeUndefined();
});
