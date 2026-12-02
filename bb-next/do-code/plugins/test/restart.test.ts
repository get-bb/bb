// What a restart of the server does to a run and to a command it has running on a person's own
// computer (docs/proposals/hosting-tiers.md, "Step one: cheap interruptions"): the run carries on
// as the server starts, and the `bash` call is run again, finds the job it began, which the
// computer kept, and answers with all of what it printed, the command having run once.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DaemonCore } from "@do-code/computers/daemon";
import { nodeDaemonIO } from "@do-code/computers/node";
import type { ThreadState } from "@do-code/protocol";
import type { SocketLike } from "@do-code/runtime/node";
import { afterAll, describe, expect, it } from "vitest";
import type { Machine } from "../machines/contract.ts";
import { type Bb, deployment, newThread, settled, toolsOf } from "./helpers.ts";

/** An in-memory WebSocket: `like` is the server's end, `client` the daemon's. */
function socketPair() {
  const server = {
    message: [] as ((data: unknown, binary: boolean) => void)[],
    close: [] as ((code: number, reason: unknown) => void)[],
  };
  const clientMessages: ((data: string) => void)[] = [];
  let state = 1;
  const like: SocketLike = {
    get readyState() {
      return state;
    },
    send: (data) => queueMicrotask(() => clientMessages.forEach((listener) => listener(data))),
    close: (code = 1000) => {
      if (state !== 1) return;
      state = 3;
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
    },
  };
}

const ENV = { DOCODE_FOLLOW_FIRST_MS: "300" };
const dataDir = mkdtempSync(join(tmpdir(), "docode-restart-"));
const servers: Bb[] = [];
afterAll(async () => {
  for (const bb of servers) await bb.close();
});

const post = async <T>(bb: Bb, path: string, body: unknown): Promise<T> =>
  (await (await bb.request(null, "POST", path, body)).json()) as T;

/** The daemon on a computer: a real core over real files, connected to `bb`'s link. */
async function connect(bb: Bb, token: string, home: string) {
  const admitted = await bb.admitDaemon(
    new Request("http://docode.test/api/computers/connect", {
      headers: { authorization: `Bearer ${token}`, upgrade: "websocket" },
    }),
  );
  const sockets = socketPair();
  const daemon = new DaemonCore(
    nodeDaemonIO({ home, audit: () => {}, shell: "sh" }),
    sockets.client.send,
    {
      readOnly: false,
      watchEveryMs: 100,
    },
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
      jobEnds: true,
    }),
  );
  daemon.onOpen();
}

describe("a restart of the server", () => {
  it("carries the run on as it starts, and a command running on a computer is found again", async () => {
    const first = await deployment(ENV, [], dataDir);
    servers.push(first);
    const home = mkdtempSync(join(tmpdir(), "docode-restart-home-"));
    const started = await post<{ code: string; pollToken: string }>(
      first,
      "/api/computers/pair/start",
      {
        name: "desk",
        hostname: "test-box",
        platform: "linux",
        home,
        readOnly: false,
      },
    );
    await first.api<Machine>("sawyer", "POST", `/api/v1/machines/pairing/${started.code}`, {});
    const { token } = await post<{ token: string }>(first, "/api/computers/pair/poll", {
      pollToken: started.pollToken,
    });
    await connect(first, token, home);

    const thread = await newThread(first);
    const command = "echo ran >> runs; echo begun; sleep 2; echo built";
    await first.api("sawyer", "POST", `/api/v1/threads/${thread.id}/messages`, {
      text: `/tool bash ${JSON.stringify({ command, machine: "desk" })}`,
      requestId: "restart-bash",
    });
    // Running on the computer, and waited for by the call, when the server stops.
    const runs = join(home, "runs");
    for (let waited = 0; ; waited += 20) {
      if (readFileSync(runs, { flag: "a+", encoding: "utf8" }) !== "") break;
      if (waited > 10_000) throw new Error("The command never started");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await first.close();

    // The same data, and the computer dials in again a moment after the server is back.
    const second = await deployment(ENV, [], dataDir);
    servers.push(second);
    setTimeout(() => void connect(second, token, home), 300);
    // Not looked at until the command is over: the run carries on as the server starts, and
    // not when something asks for the thread or its wake-up is due (20 s from when it was set).
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    const state = await second.api<ThreadState>(
      "sawyer",
      "GET",
      `/api/v1/threads/${thread.id}/state`,
    );
    const done = settled(state)
      ? state
      : await second.follow("sawyer", thread.id, (next) => settled(next), 5_000);
    const call = toolsOf(done).at(-1)!;
    expect(call.status).toBe("done");
    expect(call.output).toContain("begun");
    expect(call.output).toContain("built");
    expect(readFileSync(runs, "utf8")).toBe("ran\n");
  }, 30_000);
});
