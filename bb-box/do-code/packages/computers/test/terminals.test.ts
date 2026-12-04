import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import {
  DaemonCore,
  type DaemonIO,
  LinkCore,
  type Pty,
  TerminalBook,
} from "../src/index.ts";
import { nodePty, ptyBacking } from "../src/node-pty.ts";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const bytes = (value: string) => new TextEncoder().encode(value);
const b64 = (value: string) => Buffer.from(value).toString("base64");

/** A terminal that prints back what is typed into it, and says its size when resized. */
function echoPty() {
  const made: { pty: Pty; killed: boolean; end(code: number): void }[] = [];
  const spawn = (): Pty => {
    let data: (bytes: Uint8Array) => void = () => {};
    let exit: (exit: {
      code: number | null;
      signal: string | null;
    }) => void = () => {};
    const one = {
      killed: false,
      end: (code: number) => exit({ code, signal: null }),
      pty: {
        write: (typed: Uint8Array) => data(typed),
        resize: (cols: number, rows: number) =>
          data(bytes(`[${cols}x${rows}]`)),
        kill: () => {
          one.killed = true;
          exit({ code: null, signal: "SIGHUP" });
        },
        onData: (listener) => void (data = listener),
        onExit: (listener) => void (exit = listener),
      } as Pty,
    };
    made.push(one);
    return one.pty;
  };
  return { spawn, made };
}

const io = (overrides: Partial<DaemonIO> = {}): DaemonIO =>
  ({ audit: () => {}, ...overrides }) as DaemonIO;

function wire(daemonIO: DaemonIO, options: { readOnly?: boolean } = {}) {
  const sent: { t: string }[] = [];
  const deliver =
    (to: () => { onFrame(raw: unknown): void }) => (frame: string) => {
      sent.push(JSON.parse(frame));
      queueMicrotask(() => to().onFrame(frame));
      return true;
    };
  const link: LinkCore = new LinkCore(
    deliver(() => daemon),
    { fileOpTimeoutMs: 500 },
  );
  const daemon: DaemonCore = new DaemonCore(
    daemonIO,
    deliver(() => link),
    options,
  );
  return { link, daemon, sent };
}

describe("the terminals a daemon keeps", () => {
  it("replays what was printed from an offset, and keeps only the last of it", async () => {
    const { spawn } = echoPty();
    const book = new TerminalBook({ spawn, scrollback: 10 });
    book.open("thread", "a", { cols: 80, rows: 24 });
    book.write("thread", "a", bytes("hello "));
    book.write("thread", "a", bytes("world"));
    expect(text((await book.read("thread", "a", { from: 6 })).bytes)).toBe(
      "world",
    );
    // Byte 0 is no longer kept: the read says where what it has starts.
    const cut = await book.read("thread", "a", { from: 0 });
    expect(cut).toMatchObject({ offset: 1, next: 11, exit: null });
    expect(text(cut.bytes)).toBe("ello world");
    // One chunk larger than everything kept is cut at its front.
    book.write("thread", "a", bytes("0123456789abcdef"));
    expect(text((await book.read("thread", "a", { from: 0 })).bytes)).toBe(
      "6789abcdef",
    );
  });

  it("waits for output, and tells the end once everything before it was read", async () => {
    const { spawn, made } = echoPty();
    const book = new TerminalBook({ spawn });
    book.open("thread", "a", {});
    const waiting = book.read("thread", "a", { from: 0, waitMs: 5_000 });
    book.write("thread", "a", bytes("late"));
    expect(text((await waiting).bytes)).toBe("late");
    expect(
      (await book.read("thread", "a", { from: 4, waitMs: 20 })).bytes,
    ).toHaveLength(0);
    book.write("thread", "a", bytes("bye"));
    made[0]!.end(3);
    expect(
      (await book.read("thread", "a", { from: 0, maxBytes: 4 })).exit,
    ).toBeNull();
    expect(await book.read("thread", "a", { from: 4 })).toMatchObject({
      next: 7,
      exit: { code: 3, signal: null },
    });
    expect(() => book.write("thread", "a", bytes("x"))).toThrow("ended");
  });

  it("keeps scopes apart, and ends a scope's terminals when it is released", () => {
    const { spawn, made } = echoPty();
    const book = new TerminalBook({ spawn });
    book.open("one", "a", {});
    book.open("two", "a", {});
    // Opening one that is open attaches to it.
    book.open("one", "a", {});
    expect(made).toHaveLength(2);
    book.release("one");
    expect(made.map((one) => one.killed)).toEqual([true, false]);
    expect(book.list("one")).toEqual([]);
    expect(book.list("two")).toHaveLength(1);
    book.closeAll();
    expect(made[1]!.killed).toBe(true);
  });
});

describe("terminal frames", () => {
  it("opens, types, reads by offset, resizes and closes over the link", async () => {
    const { spawn, made } = echoPty();
    const { link } = wire(io({ terminals: new TerminalBook({ spawn }) }));
    const opened = await link.term({
      op: "open",
      scope: "t",
      term: "a",
      cols: 100,
      rows: 30,
    });
    expect(opened).toMatchObject({
      id: "a",
      cols: 100,
      rows: 30,
      next: 0,
      exit: null,
    });
    await link.term({ op: "write", scope: "t", term: "a", data: b64("ls\n") });
    expect(
      await link.term({ op: "read", scope: "t", term: "a", from: 0 }),
    ).toMatchObject({
      offset: 0,
      next: 3,
      data: b64("ls\n"),
    });
    await link.term({
      op: "resize",
      scope: "t",
      term: "a",
      cols: 120,
      rows: 40,
    });
    expect(
      await link.term({ op: "read", scope: "t", term: "a", from: 3 }),
    ).toMatchObject({
      data: b64("[120x40]"),
      cols: 120,
      rows: 40,
    });
    expect(await link.term({ op: "list", scope: "t" })).toHaveLength(1);
    await link.term({ op: "close", scope: "t", term: "a" });
    expect(made[0]!.killed).toBe(true);
    await expect(
      link.term({ op: "read", scope: "t", term: "a" }),
    ).rejects.toMatchObject({
      code: "not_found",
    });
  });

  it("refuses a terminal on a read-only computer, and says so where it cannot open one", async () => {
    const { spawn, made } = echoPty();
    const readOnly = wire(io({ terminals: new TerminalBook({ spawn }) }), {
      readOnly: true,
    });
    await expect(
      readOnly.link.term({
        op: "open",
        scope: "t",
        term: "a",
        cols: 80,
        rows: 24,
      }),
    ).rejects.toMatchObject({ code: "read_only" });
    await expect(
      readOnly.link.term({ op: "write", scope: "t", term: "a", data: "" }),
    ).rejects.toMatchObject({ code: "read_only" });
    expect(made).toHaveLength(0);
    const without = wire(io());
    await expect(
      without.link.term({ op: "list", scope: "t" }),
    ).rejects.toMatchObject({
      code: "bad_request",
    });
  });
});

describe("tunnel frames", () => {
  const read = async (stream: ReadableStream<Uint8Array>) =>
    text(await new Response(stream).bytes());

  it("carries a request and its answer, bodies in pieces, without the headers of one hop", async () => {
    let seen:
      | {
          port: number;
          method: string;
          path: string;
          headers: [string, string][];
        }
      | undefined;
    let sentBody = "";
    const { link, sent } = wire(
      io({
        http: async (request) => {
          seen = request;
          for await (const piece of request.body ?? []) sentBody += text(piece);
          return {
            status: 201,
            headers: [
              ["Content-Type", "text/plain"],
              ["Transfer-Encoding", "chunked"],
              ["Connection", "keep-alive"],
            ],
            body: (async function* () {
              yield bytes("one ");
              yield bytes("two");
            })(),
          };
        },
      }),
    );
    const answer = await link.http({
      port: 3000,
      method: "POST",
      path: "/submit?x=1",
      headers: [
        ["Accept", "*/*"],
        ["Connection", "close"],
        ["Host", "app.example"],
      ],
      body: new Response("posted").body,
    });
    expect(answer.status).toBe(201);
    expect(answer.headers).toEqual([["Content-Type", "text/plain"]]);
    expect(await read(answer.body)).toBe("one two");
    expect(seen).toMatchObject({
      port: 3000,
      method: "POST",
      path: "/submit?x=1",
    });
    expect(seen!.headers).toEqual([["Accept", "*/*"]]);
    expect(sentBody).toBe("posted");
    expect(sent.map((frame) => frame.t)).toEqual([
      "http",
      "http_body",
      "http_body",
      "http_head",
      "http_chunk",
      "http_chunk",
      "http_chunk",
    ]);
  });

  it("says nothing is listening, refuses what is not a port, and stops when nobody reads", async () => {
    let aborted = false;
    const { link } = wire(
      io({
        http: async (request) => {
          if (request.port === 9)
            throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
          return {
            status: 200,
            headers: [],
            body: (async function* () {
              yield bytes("first");
              await new Promise<void>((resolve) =>
                request.signal.addEventListener("abort", () => resolve()),
              );
              aborted = true;
            })(),
          };
        },
      }),
    );
    const ask = { method: "GET", path: "/", headers: [] };
    await expect(link.http({ ...ask, port: 9 })).rejects.toMatchObject({
      code: "not_found",
      message: "Nothing is listening on port 9.",
    });
    await expect(link.http({ ...ask, port: 70000 })).rejects.toMatchObject({
      code: "bad_request",
    });
    const answer = await link.http({ ...ask, port: 80 });
    const reader = answer.body.getReader();
    expect(text((await reader.read()).value!)).toBe("first");
    await reader.cancel();
    await expect.poll(() => aborted).toBe(true);
  });
});

describe.skipIf(ptyBacking() === "none")("a real tty", () => {
  it(`runs a shell on one (${ptyBacking()}), resizes it, and reports how it ended`, async () => {
    const book = new TerminalBook({
      spawn: (options) => nodePty({ ...options, home: tmpdir(), shell: "sh" }),
    });
    book.open("t", "a", { cols: 91, rows: 17, env: { PS1: "$ " } });
    // Each step reads from the start until it sees what it waits for, and fails saying which
    // step it was and what the terminal printed, rather than leaving the test to time out.
    let exit: { code: number | null; signal: string | null } | null = null;
    const until = async (step: string, wanted: (seen: string) => boolean) => {
      let all = "";
      const deadline = Date.now() + 8_000;
      for (let from = 0; !wanted(all);) {
        if (Date.now() > deadline || exit !== null) {
          const why =
            exit === null
              ? "not seen in 8 s"
              : `the shell ended (${JSON.stringify(exit)})`;
          throw new Error(
            `Waiting for ${step}: ${why}. It printed ${JSON.stringify(all)}`,
          );
        }
        const piece = await book.read("t", "a", { from, waitMs: 1_000 });
        all += text(piece.bytes);
        from = piece.next;
        exit = piece.exit;
      }
      return all;
    };
    book.write("t", "a", bytes("test -t 0 && echo is-a-tty; stty size\n"));
    expect(
      await until("the size it opened with", (seen) => seen.includes("17 91")),
    ).toContain("is-a-tty");
    if (ptyBacking() === "python") {
      book.resize("t", "a", 120, 40);
      book.write("t", "a", bytes("stty size\n"));
      await until("the size after the resize", (seen) =>
        seen.includes("40 120"),
      );
    }
    book.write("t", "a", bytes("exit 7\n"));
    await until("the end of the shell", () => exit !== null);
    expect(exit).toEqual({ code: 7, signal: null });
  }, 30_000);
});
