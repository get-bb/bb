import { describe, expect, it } from "vitest";
import {
  DaemonCore,
  type DaemonIO,
  type TunnelSocketRequest,
} from "../src/daemon-core.ts";
import {
  LinkCore,
  RemoteError,
  type TunnelSocketEvent,
} from "../src/link-core.ts";

/** A link and a daemon wired back to back, and the WebSockets the daemon was asked to open. */
function wire(refuse?: Error) {
  const dialled: (TunnelSocketRequest & {
    sent: (string | Uint8Array)[];
    closed?: [number?, string?];
  })[] = [];
  const io: Partial<DaemonIO> = {
    audit: () => {},
    ws: async (request) => {
      if (refuse !== undefined) throw refuse;
      const held = {
        ...request,
        sent: [] as (string | Uint8Array)[],
        closed: undefined as never,
      };
      dialled.push(held);
      return {
        protocol: request.protocols.includes("chat") ? "chat" : "",
        send: (data) => void held.sent.push(data),
        close: (code, reason) => void (held.closed = [code, reason] as never),
      };
    },
  };
  let up = true;
  const deliver =
    (to: () => { onFrame(raw: unknown): void }) => (frame: string) => {
      if (up) queueMicrotask(() => to().onFrame(frame));
      return up;
    };
  const link: LinkCore = new LinkCore(deliver(() => daemon));
  const daemon: DaemonCore = new DaemonCore(
    io as DaemonIO,
    deliver(() => link),
  );
  return { link, daemon, dialled, drop: () => (up = false) };
}
const ask = {
  port: 5173,
  path: "/hmr?x=1",
  headers: [["cookie", "a=b"]] as [string, string][],
  protocols: ["chat"],
};
const tick = () => new Promise((done) => setTimeout(done, 5));
const read = async (events: ReadableStream<TunnelSocketEvent>) => {
  const all: TunnelSocketEvent[] = [];
  for await (const event of events as never as AsyncIterable<TunnelSocketEvent>)
    all.push(event);
  return all;
};

describe("a WebSocket through the tunnel", () => {
  it("opens to the port, carries text and bytes both ways, and tells the server's close", async () => {
    const { link, dialled } = wire();
    const socket = await link.socket(ask);
    expect(socket.protocol).toBe("chat");
    expect(dialled[0]).toMatchObject({
      port: 5173,
      path: "/hmr?x=1",
      headers: [["cookie", "a=b"]],
    });
    socket.send("hello", false);
    socket.send("AAEC/w==", true);
    await tick();
    expect(dialled[0]!.sent).toEqual(["hello", new Uint8Array([0, 1, 2, 255])]);
    dialled[0]!.onMessage("reload");
    dialled[0]!.onMessage(new Uint8Array([9, 8]));
    dialled[0]!.onClose(4000, "done");
    expect(await read(socket.events)).toEqual([
      { data: "reload", binary: false },
      { data: "CQg=", binary: true },
      { close: true, code: 4000, reason: "done" },
    ]);
  });

  it("closes the machine's end when the person's closes, and when nobody reads any more", async () => {
    const { link, dialled } = wire();
    const first = await link.socket(ask);
    first.close(1000, "bye");
    const second = await link.socket(ask);
    await second.events.cancel();
    await tick();
    expect(dialled[0]!.closed).toEqual([1000, "bye"]);
    expect(dialled[1]!.closed).toEqual([1001, "Nobody is listening"]);
    // A message for one that is over goes nowhere.
    first.send("late", false);
    await tick();
    expect(dialled[0]!.sent).toEqual([]);
  });

  it("says so when nothing listens, and ends what was open when the daemon's connection drops", async () => {
    const refused = wire(
      Object.assign(new Error("refused"), { code: "ECONNREFUSED" }),
    );
    await expect(refused.link.socket(ask)).rejects.toMatchObject({
      code: "not_found",
    });
    const { link, daemon, dialled, drop } = wire();
    const socket = await link.socket(ask);
    drop();
    link.onOffline();
    daemon.onOpen();
    expect(await read(socket.events)).toEqual([
      { close: true, code: 1001, reason: "The computer went offline" },
    ]);
    expect(dialled[0]!.closed).toEqual([1001, "The link went away"]);
    await expect(link.socket(ask)).rejects.toBeInstanceOf(RemoteError);
  });
});
