import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { openNodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import { afterAll, describe, expect, it, vi } from "vitest";
import { withTimeout } from "../src/deadline.ts";
import { isTransientError } from "../src/transient.ts";
import {
  fileBlobs,
  NodeActorNamespace,
  openNodeAppDatabase,
} from "../src/node/index.ts";
import { type SocketLike } from "../src/node/index.ts";
import {
  CONFORMANCE_AUTO_RESPONSE,
  conformanceActor,
  registerAppDatabaseConformance,
  registerHostConformance,
  registerSocketConformance,
  type TestSocket,
} from "../src/testing.ts";

const directory = mkdtempSync(join(tmpdir(), "docode-runtime-"));
const open = () =>
  new NodeActorNamespace({
    directory: join(directory, "actors"),
    factory: conformanceActor,
    blobs: (name) =>
      fileBlobs(join(directory, "blobs", encodeURIComponent(name))),
    socketAutoResponse: CONFORMANCE_AUTO_RESPONSE,
  });

/** An in-memory socket: the server end has the shape of a `ws` socket, the client end is the test's. */
function socketPair(): { server: SocketLike; client: TestSocket } {
  const listeners = {
    message: [] as ((data: unknown, binary: boolean) => void)[],
    close: [] as ((code: number, reason: unknown) => void)[],
  };
  const inbox: string[] = [];
  const waiting: ((message: string) => void)[] = [];
  const closed = Promise.withResolvers<number>();
  let state = 1;
  const server: SocketLike = {
    get readyState() {
      return state;
    },
    send: (data) => {
      const next = waiting.shift();
      if (next) next(data);
      else inbox.push(data);
    },
    close: (code = 1000) => {
      if (state !== 1) return;
      state = 3;
      closed.resolve(code);
      for (const listener of listeners.close) listener(code, "");
    },
    on: (event: string, listener: never) => {
      if (event === "message" || event === "close")
        listeners[event].push(listener);
      return server;
    },
  };
  const client: TestSocket = {
    send: (data) =>
      queueMicrotask(() =>
        listeners.message.forEach((listener) => listener(data, false)),
      ),
    close: (code = 1000) => {
      if (state !== 1) return;
      state = 3;
      queueMicrotask(() =>
        listeners.close.forEach((listener) => listener(code, "")),
      );
    },
    next: () => {
      const ready = inbox.shift();
      return ready === undefined
        ? new Promise((resolve) => waiting.push(resolve))
        : Promise.resolve(ready);
    },
    closed: closed.promise,
  };
  return { server, client };
}

let namespace = open();
let counter = 0;
afterAll(() => namespace.close());

registerHostConformance({ describe, it, expect }, "Node", {
  namespace: () => namespace,
  uniqueName: () => `agent:${++counter}`,
});

registerSocketConformance({ describe, it, expect }, "Node", {
  namespace: () => namespace,
  uniqueName: () => `agent:${++counter}`,
  connect: async (name, tag) => {
    const { server, client } = socketPair();
    await namespace.connect(
      name,
      server,
      new Request(`http://actor/connect?tag=${tag}`),
    );
    return client;
  },
});

registerAppDatabaseConformance({ describe, it, expect }, "Node", async () => {
  return openNodeAppDatabase(
    join(mkdtempSync(join(tmpdir(), "docode-app-")), "app.sqlite"),
  ).app;
});

describe("Node: app database statements", () => {
  const fresh = () =>
    openNodeAppDatabase(
      join(mkdtempSync(join(tmpdir(), "docode-stmt-")), "app.sqlite"),
    );

  it("reuses a statement with new parameters, after an error, and inside a batch", async () => {
    const { app } = fresh();
    await app.run("CREATE TABLE t (k TEXT PRIMARY KEY, v TEXT)");
    await app.run("INSERT INTO t (k, v) VALUES (?, ?)", "a", "1");
    await expect(
      app.run("INSERT INTO t (k, v) VALUES (?, ?)", "a", "2"),
    ).rejects.toThrow(/UNIQUE/);
    await app.run("INSERT INTO t (k, v) VALUES (?, ?)", "b", null);
    await app.batch([
      { sql: "INSERT INTO t (k, v) VALUES (?, ?)", params: ["c", "3"] },
      { sql: "INSERT INTO t (k, v) VALUES (?, ?)", params: ["d", "4"] },
    ]);
    expect(await app.get("SELECT v FROM t WHERE k = ?", "a")).toEqual({
      v: "1",
    });
    expect(await app.get("SELECT v FROM t WHERE k = ?", "b")).toEqual({
      v: null,
    });
    expect(await app.get("SELECT v FROM t WHERE k = ?", "z")).toBeUndefined();
    expect(
      (await app.all<{ k: string }>("SELECT k FROM t ORDER BY k")).map(
        ({ k }) => k,
      ),
    ).toEqual(["a", "b", "c", "d"]);
  });

  it("keeps working past the cache's size", async () => {
    const { app } = fresh();
    for (let round = 0; round < 2; round++) {
      for (let index = 0; index < 300; index++) {
        expect(await app.get(`SELECT ${index} AS n`)).toEqual({ n: index });
      }
    }
  });

  it("says the database is closed, and prepares again once it is reopened", async () => {
    const { database, app } = fresh();
    expect(await app.get("SELECT 1 AS n")).toEqual({ n: 1 });
    database.close();
    await expect(app.get("SELECT 1 AS n")).rejects.toThrow(/not open/);
    database.open();
    expect(await app.get("SELECT 1 AS n")).toEqual({ n: 1 });
    database.close();
    database.open();
    // Closed and reopened between two uses: the cached statement was finalized.
    expect(await app.get("SELECT 1 AS n")).toEqual({ n: 1 });
    database.close();
  });
});

describe("Node: restart", () => {
  const call = async <T>(name: string, path: string) =>
    (await (
      await namespace.get(name).fetch(new Request(`http://actor${path}`))
    ).json()) as T;

  it("keeps an actor's data and re-arms its alarm after a restart", async () => {
    const name = "agent:restart";
    await call(name, "/put?key=k&value=kept");
    await call(name, "/alarm/set?in=200");
    await namespace.close();

    namespace = open();
    expect((await call<{ value: string }>(name, "/get?key=k")).value).toBe(
      "kept",
    );
    // Not started yet: the alarm is recorded but no timer is armed.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(
      (await call<{ fired: unknown[] }>(name, "/alarm/fired")).fired.length,
    ).toBe(0);

    namespace.start();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(
      (await call<{ fired: unknown[] }>(name, "/alarm/fired")).fired.length,
    ).toBe(1);
  });

  it("fires an alarm set as live at once after a restart, and leaves another for its time", async () => {
    const fired: string[] = [];
    const dir = join(directory, "live");
    const make = () =>
      new NodeActorNamespace({
        directory: dir,
        factory: (host) => ({
          fetch: async (request) => {
            const live = new URL(request.url).searchParams.get("live") === "1";
            await host.setAlarm(host.now() + 60_000, { live });
            return new Response("ok");
          },
          alarm: async () => void fired.push(host.name),
        }),
        blobs: () => fileBlobs(join(directory, "live-blobs")),
      });
    let live = make();
    await live.get("running").fetch(new Request("http://actor/?live=1"));
    await live.get("resting").fetch(new Request("http://actor/?live=0"));
    await live.close();
    live = make();
    try {
      live.start();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(fired).toEqual(["running"]);
    } finally {
      await live.close();
    }
  });

  it("retries an alarm whose handler rejects", async () => {
    let attempts = 0;
    const failing = new NodeActorNamespace({
      directory: join(directory, "failing"),
      factory: (host) => ({
        fetch: async () => {
          await host.setAlarm(host.now());
          return new Response("ok");
        },
        alarm: async () => {
          if (++attempts === 1) throw new Error("first attempt fails");
        },
      }),
      blobs: () => fileBlobs(join(directory, "failing-blobs")),
      onError: () => {},
    });
    try {
      await failing.get("a").fetch(new Request("http://actor/"));
      const deadline = Date.now() + 8_000;
      while (attempts < 2 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(attempts).toBe(2);
    } finally {
      await failing.close();
    }
  }, 10_000);
});

describe("Node: database facade", () => {
  it("is the facade pi-durable ships", async () => {
    const database = await openNodeSqliteDatabase(":memory:");
    await database.exec("CREATE TABLE t (v TEXT)");
    await database.close();
    expect(BACKGROUND_CONTEXT).toBeDefined();
  });
});

describe("Node: unloading an idle actor", () => {
  const made: string[] = [];
  const namespace = new NodeActorNamespace({
    directory: join(directory, "evicted"),
    factory: (host) => {
      made.push(host.name);
      return conformanceActor(host);
    },
    blobs: (name) =>
      fileBlobs(join(directory, "blobs", encodeURIComponent(name))),
    idleMs: 40,
  });
  afterAll(() => namespace.close());
  const call = async (name: string, path: string) =>
    (
      await namespace.get(name).fetch(new Request(`http://actor${path}`))
    ).json();

  it("unloads an actor that has had nothing to do, and loads it again with what it stored", async () => {
    await call("sleepy", "/put?key=k&value=kept");
    expect(made).toEqual(["sleepy"]);
    await new Promise((resolve) => setTimeout(resolve, 150));
    // It was unloaded meanwhile: the next request builds it again, on the same database.
    expect(await call("sleepy", "/get?key=k")).toEqual({ value: "kept" });
    expect(made).toEqual(["sleepy", "sleepy"]);
  });

  it("unloads on request, but never an actor with a response still being read", async () => {
    made.length = 0;
    await call("asked", "/put?key=k&value=1");
    expect(await namespace.evict("asked")).toBe(true);
    expect(await namespace.evict("asked")).toBe(false);
    const response = await namespace
      .get("asked")
      .fetch(new Request("http://actor/get?key=k"));
    // Its body has not been read yet, so it is still in use.
    expect(await namespace.evict("asked")).toBe(false);
    expect(await response.json()).toEqual({ value: "1" });
    expect(await namespace.evict("asked")).toBe(true);
    expect(made).toEqual(["asked", "asked"]);
  });
});

describe("what kind of failure it was", () => {
  it("counts a store or an actor that did not answer in time as passing, and nothing else", () => {
    const late = "The database did not answer within 30 s.";
    expect(isTransientError(new Error(late))).toBe(true);
    expect(
      isTransientError(
        "The document docode.enabled was not answered within 30 s.",
      ),
    ).toBe(true);
    expect(isTransientError(new Error("no such table: docode_threads"))).toBe(
      false,
    );
  });
});

describe("a time limit that is cleared", () => {
  it("leaves no timer pending once the work is done, or has failed", async () => {
    vi.useFakeTimers();
    try {
      expect(await withTimeout(20_000, async () => "done")).toBe("done");
      expect(vi.getTimerCount()).toBe(0);
      await expect(
        withTimeout(20_000, async () => {
          throw new Error("no");
        }),
      ).rejects.toThrow("no");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts the work when its time runs out, as AbortSignal.timeout() does", async () => {
    vi.useFakeTimers();
    try {
      const waited = withTimeout(
        20_000,
        (signal) =>
          new Promise<never>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason));
          }),
      );
      const failed = expect(waited).rejects.toMatchObject({
        name: "TimeoutError",
      });
      await vi.advanceTimersByTimeAsync(20_000);
      await failed;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts with the caller's signal too, for the caller's reason, and without a limit", async () => {
    const caller = new AbortController();
    const waited = withTimeout(
      undefined,
      (signal) =>
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
      caller.signal,
    );
    caller.abort(new Error("stopped"));
    await expect(waited).rejects.toThrow("stopped");
    // One that was aborted before the work began.
    expect(
      await withTimeout(1_000, async (signal) => signal.aborted, caller.signal),
    ).toBe(true);
  });

  // `AbortSignal.timeout()` cannot be cleared: its timer stays pending until it runs out,
  // however soon the answer came. See `withTimeout`.
  it("is the only kind anything a server or an actor runs uses", () => {
    const root = resolve(import.meta.dirname, "../../..");
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.name === "node_modules" ||
        entry.name === "test" ||
        entry.name === "dist"
          ? []
          : entry.isDirectory()
            ? files(join(dir, entry.name))
            : /(?<!\.test)\.ts$/.test(entry.name)
              ? [join(dir, entry.name)]
              : [],
      );
    const sources = [
      ...[
        "computers",
        "plugin",
        "protocol",
        "runtime",
        "sandbox",
        "server",
      ].map((name) => `packages/${name}/src`),
      "plugins",
      // Do Code's backend as a bb box app.
      "../apps/do-code/src",
    ].flatMap((dir) => files(join(root, dir)));
    expect(sources.length).toBeGreaterThan(100);
    const using = sources.filter(
      (path) =>
        !path.endsWith("runtime/src/deadline.ts") &&
        readFileSync(path, "utf8").includes("AbortSignal.timeout("),
    );
    expect(using.map((path) => relative(root, path))).toEqual([]);
  });
});

describe("file blobs, taking a body in as it arrives", () => {
  const pieces = (...parts: (string | Error)[]) =>
    new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = parts.shift();
        if (next === undefined) return controller.close();
        if (next instanceof Error) return controller.error(next);
        controller.enqueue(new TextEncoder().encode(next));
      },
    });

  it("keeps it under a key only when told to, and nothing of one that fails or is dropped", async () => {
    const root = join(directory, "receiving");
    const blobs = fileBlobs(root);
    const kept = await blobs.receive(pieces("one ", "two"));
    expect(kept.size).toBe(7);
    expect(await blobs.list("")).toEqual([]);
    await kept.keep("people/ada/u1", {
      contentType: "text/plain",
      name: "Résumé.txt",
    });
    const read = await blobs.get("people/ada/u1");
    expect([
      read?.contentType,
      read?.name,
      new TextDecoder().decode(await read!.bytes()),
    ]).toEqual(["text/plain", "Résumé.txt", "one two"]);

    const dropped = await blobs.receive(pieces("three"));
    await dropped.drop();
    await expect(
      blobs.receive(pieces("four", new Error("cut off"))),
    ).rejects.toThrow("cut off");
    expect((await blobs.list("")).map((one) => one.key)).toEqual([
      "people/ada/u1",
    ]);
    // Nothing half-written is left behind.
    expect(readdirSync(join(root, ".receiving"))).toEqual([]);
  });
});

describe("file blobs under a key too long to be a file's name", () => {
  it("are kept, read, listed under their key, and deleted", async () => {
    const blobs = fileBlobs(join(directory, "long-names"));
    // A message's file under its name, escaped as `messageFileKey` does: 10 bytes a letter on disk.
    const key = `attachments/f1/${encodeURIComponent(`${"é".repeat(150)}.txt`)}`;
    const nested = `${"x".repeat(300)}/inner.bin`;
    await blobs.put(key, new TextEncoder().encode("long"), {
      contentType: "text/plain",
    });
    await blobs.put(nested, new Uint8Array([1, 2]));
    const read = await blobs.get(key);
    expect([
      read?.key,
      read?.contentType,
      new TextDecoder().decode(await read!.bytes()),
    ]).toEqual([key, "text/plain", "long"]);
    expect((await blobs.list("attachments/f1/")).map((one) => one.key)).toEqual(
      [key],
    );
    expect((await blobs.list("")).map((one) => one.key).sort()).toEqual(
      [key, nested].sort(),
    );
    expect(await blobs.getRange(nested, 1, 1)).toEqual(new Uint8Array([2]));
    await blobs.delete(key);
    expect(await blobs.head(key)).toBeUndefined();
    expect((await blobs.list("")).map((one) => one.key)).toEqual([nested]);
  });
});
