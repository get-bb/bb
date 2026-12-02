import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DaemonCore } from "@do-code/computers/daemon";
import { nodeDaemonIO } from "@do-code/computers/node";
import type { SocketLike } from "@do-code/runtime/node";
import type { Machine } from "../machines/contract.ts";
import type { Bb } from "./helpers.ts";

/** Two ends of a socket in one process: the server's side as it sees one, and the daemon's. */
function socketPair() {
  const server = {
    message: [] as ((data: unknown, binary: boolean) => void)[],
    close: [] as ((code: number, reason: unknown) => void)[],
  };
  const clientMessages: ((data: string) => void)[] = [];
  const closed = Promise.withResolvers<number>();
  let state = 1;
  const like: SocketLike = {
    get readyState() {
      return state;
    },
    send: (data) => queueMicrotask(() => clientMessages.forEach((listener) => listener(data))),
    close: (code = 1000) => {
      if (state !== 1) return;
      state = 3;
      closed.resolve(code);
      server.close.forEach((listener) => listener(code, ""));
    },
    on: (event: string, listener: never) => {
      if (event === "message" || event === "close") server[event].push(listener);
      return like;
    },
  };
  return {
    like,
    client: {
      send: (data: string) => {
        if (state !== 1) return false;
        queueMicrotask(() => server.message.forEach((listener) => listener(data, false)));
        return true;
      },
      onMessage: (listener: (data: string) => void) => void clientMessages.push(listener),
      closed: closed.promise,
    },
  };
}

/**
 * Pair a computer of `user`'s under `name` and connect its daemon: a real core over real files
 * in a folder of its own, which is the computer's home. As `computers.test.ts` does it, for
 * tests of what does and does not happen on a person's own computer.
 */
export async function pairedComputer(
  bb: Bb,
  name: string,
  user = "sawyer",
): Promise<{ home: string; machine: Machine; close(): void }> {
  const home = mkdtempSync(join(tmpdir(), "docode-paired-home-"));
  const post = async <T>(path: string, body: unknown): Promise<T> =>
    (await (await bb.request(null, "POST", path, body)).json()) as T;
  const started = await post<{ code: string; pollToken: string }>("/api/computers/pair/start", {
    name,
    hostname: "test-box",
    platform: "linux",
    home,
    readOnly: false,
  });
  const machine = await bb.api<Machine>(
    user,
    "POST",
    `/api/v1/machines/pairing/${started.code}`,
    {},
  );
  const polled = await post<{ token?: string }>("/api/computers/pair/poll", {
    pollToken: started.pollToken,
  });
  const admitted = await bb.admitDaemon(
    new Request("http://docode.test/api/computers/connect", {
      headers: { authorization: `Bearer ${polled.token!}`, upgrade: "websocket" },
    }),
  );
  const sockets = socketPair();
  const daemon = new DaemonCore(
    nodeDaemonIO({ home, audit: () => {}, shell: "sh" }),
    sockets.client.send,
    { readOnly: false },
  );
  sockets.client.onMessage((data) => daemon.onFrame(data));
  await bb.connectComputer(admitted!.computerId, sockets.like, admitted!.request);
  sockets.client.send(
    JSON.stringify({
      t: "hello",
      platform: "linux",
      hostname: "test-box",
      home,
      readOnly: false,
      version: "test",
      jobs: true,
    }),
  );
  daemon.onOpen();
  return { home, machine, close: () => sockets.like.close() };
}
