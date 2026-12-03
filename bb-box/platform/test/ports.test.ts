/**
 * The tests' own ports (test/platform.ts): a block a test holds, while its platform is down, is
 * passed over by every other start, in any process; and a start that asks for that port waits
 * its turn. A browser suite's engines are files of their own, at once, and each restarts a
 * platform on its block. Each part holds one block as another test would, for a moment, so the
 * files running beside this one are not kept waiting.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { cleanUp, freeStartPort, portBase, startPlatform } from "./platform.ts";

afterAll(cleanUp);

const blocks = Array.from({ length: 8 }, (_, i) => portBase + 6 * i);

/** A ticket for a port, as a test of another process (this one's parent, which is running) takes. */
const holdAsAnother = (port: number) => {
  const queue = join(tmpdir(), `bb-box-test-port-${port}`);
  mkdirSync(queue, { recursive: true });
  const ticket = join(queue, `${String(Date.now() - 1000).padStart(15, "0")}-${process.ppid}-test`);
  writeFileSync(ticket, "");
  return () => rmSync(ticket, { force: true });
};

const free = (port: number) =>
  new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });

test("a block another test holds is passed over, though nothing listens on it", async () => {
  // A block nobody is on, so that only the hold keeps a start off it.
  let port: number | undefined;
  for (const block of blocks.toSorted(() => Math.random() - 0.5)) {
    if (await free(block)) {
      port = block;
      break;
    }
  }
  expect(port).toBeDefined();
  const release = holdAsAnother(port!);
  const picked = new Set<number>();
  try {
    for (let i = 0; i < 100; i++) {
      const found = await freeStartPort(undefined, Date.now() + 5000);
      if (found !== undefined) picked.add(found);
    }
    expect(await free(port!)).toBe(true);
  } finally {
    release();
  }
  expect(picked.size).toBeGreaterThan(0);
  expect(picked.has(port!)).toBe(false);
});

test("a start that asks for a port another test holds waits its turn", async () => {
  const port = blocks[Math.floor(Math.random() * blocks.length)]!;
  const release = holdAsAnother(port);
  const asked = Date.now();
  setTimeout(release, 1500);
  const platform = await startPlatform({ port });
  expect(Date.now() - asked).toBeGreaterThanOrEqual(1500);
  expect(platform.port).toBe(port);
  await platform.stop();
});
