import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  awake,
  awakeServer,
  gate,
  inhibitor,
  limits,
  limitsHost,
  limitsServer,
  machines,
  store,
  threads,
  type Machine,
} from "./zero-plugins.js";
import {
  call,
  cell,
  createKernel,
  derive,
  event,
  link,
  plugin,
  point,
  service,
  signal,
  state,
} from "./zero.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

const notes = service("notes:main", {
  count: state(z.number()),
  read: call(z.string(), z.string()),
  saved: event(z.string()),
});
const provideNotes = (version: string, trace: string[] = []) =>
  plugin({}, (_, scope) => {
    scope.effect(() => () => void trace.push("closed " + version));
    scope.provide(notes, {
      count: cell(1),
      read: (id) => version + ":" + id,
      saved: signal<string>(),
    });
    if (version === "bad") throw Error("refused");
  });
const quiet = () => {
  const errors: string[] = [];
  const kernel = createKernel({
    report: (owner, error) => void errors.push(owner + ": " + String(error)),
  });
  return { kernel, errors };
};

describe("lifetimes", () => {
  it("runs a plugin only while everything it needs exists", async () => {
    const { kernel } = quiet();
    const seen: string[] = [];
    await kernel.load(
      "reader",
      plugin({ notes }, async ({ notes }, scope) => {
        scope.effect(() => () => void seen.push("stop"));
        seen.push(await notes.read("a"));
      }),
    );
    await tick();
    expect(seen).toEqual([]);
    await kernel.load("notes", provideNotes("v1"));
    await tick();
    expect(kernel.running("reader")).toBe(true);
    await kernel.unload("notes");
    await tick();
    expect(kernel.running("reader")).toBe(false);
    await kernel.load("notes", provideNotes("v2"));
    await tick();
    expect(seen).toEqual(["v1:a", "stop", "v2:a"]);
  });

  it("follows an optional service without restarting the plugin", async () => {
    const { kernel } = quiet();
    const seen: string[] = [];
    await kernel.load(
      "reader",
      plugin({}, (_, scope) => {
        seen.push("start");
        scope.with({ notes }, async ({ notes }) => {
          seen.push(await notes.read("a"));
        });
      }),
    );
    await kernel.load("notes", provideNotes("v1"));
    await tick();
    await kernel.unload("notes");
    await kernel.load("notes", provideNotes("v2"));
    await tick();
    expect(seen).toEqual(["start", "v1:a", "v2:a"]);
  });

  it("keeps the old version when a replacement fails, then swaps once", async () => {
    const { kernel } = quiet();
    const trace: string[] = [];
    let read: ((id: string) => Promise<string>) | undefined;
    await kernel.load("notes", provideNotes("v1", trace));
    await kernel.load(
      "reader",
      plugin({ notes }, ({ notes }) => void (read = notes.read)),
    );
    await tick();
    const first = read!;
    await expect(
      kernel.load("notes", provideNotes("bad", trace)),
    ).rejects.toThrow("refused");
    expect(await first("a")).toBe("v1:a");
    await kernel.load("notes", provideNotes("v2", trace));
    await tick();
    expect(await read!("a")).toBe("v2:a");
    await expect(first("a")).rejects.toThrow();
    expect(trace).toEqual(["closed bad", "closed v1"]);
  });

  it("restarts a failing child with backoff and leaves its parent alone", async () => {
    const { kernel, errors } = quiet();
    let starts = 0;
    await kernel.load(
      "flaky",
      plugin({}, (_, scope) => {
        scope.with({}, () => {
          if (++starts < 3) throw Error("offline");
        });
      }),
    );
    await tick();
    expect([starts, kernel.running("flaky")]).toEqual([1, true]);
    await tick(1_000);
    expect(starts).toBe(2);
    await tick(1_000);
    expect(starts).toBe(2);
    await tick(1_000);
    expect(starts).toBe(3);
    await tick(120_000);
    expect(starts).toBe(3);
    expect(errors).toHaveLength(2);
  });
});

it("leaves a plugin that failed to load stopped until it is reloaded", async () => {
  const { kernel, errors } = quiet();
  await kernel.load(
    "broken",
    plugin({}, () => {
      throw Error("bug");
    }),
  );
  await tick();
  await kernel.load("notes", provideNotes("v1"));
  await tick(60_000);
  expect(errors).toEqual(["broken: Error: bug"]);
  await kernel.load(
    "broken",
    plugin({}, () => {}),
  );
  await tick();
  expect(kernel.running("broken")).toBe(true);
});

describe("contributions", () => {
  const tools = point<string>("bb:tools");

  it("lists live contributions, including ones that change over time", async () => {
    const { kernel } = quiet();
    const mode = cell("draft");
    const list = kernel.list(tools);
    const seen: (readonly string[])[] = [];
    list.subscribe(() => void seen.push(list.get()));
    await kernel.load(
      "a",
      plugin({}, (_, scope) => {
        scope.provide(tools, "fixed");
        scope.provide(
          tools,
          derive([mode], (mode) => "tool:" + mode),
        );
      }),
    );
    await tick();
    await mode.set("final");
    await kernel.unload("a");
    expect(seen).toEqual([
      ["fixed", "tool:draft"],
      ["fixed", "tool:final"],
      [],
    ]);
  });

  it("checks permissions the user can read before any code runs", async () => {
    const { kernel, errors } = quiet();
    const setup = vi.fn();
    await expect(
      kernel.load("greedy", plugin({ store }, setup), []),
    ).rejects.toThrow("greedy was not granted bb:store");
    expect(setup).not.toHaveBeenCalled();
    await kernel.load(
      "sneaky",
      plugin({}, (_, scope) => scope.provide(tools, "x")),
      [],
    );
    await tick();
    expect(errors).toEqual(["sneaky: Error: sneaky was not granted bb:tools"]);
  });
});

describe("places", () => {
  it("gives the app the same service over a validated wire", async () => {
    const server = quiet().kernel;
    const app = quiet().kernel;
    const count = cell(1);
    const saved = signal<string>();
    const read = vi.fn((id: string) => "note " + id);
    await server.load(
      "notes",
      plugin({}, (_, scope) => scope.provide(notes, { count, saved, read })),
    );
    const seen: unknown[] = [];
    await app.load(
      "view",
      plugin({ notes }, async ({ notes }, scope) => {
        scope.on(notes.count, (n) => void seen.push(n));
        scope.on(notes.saved, (id) => void seen.push(id));
        seen.push(await notes.read("a"));
        await expect(notes.read(5 as never)).rejects.toThrow();
      }),
    );
    const disconnect = link(server, app);
    await tick();
    await count.set(2);
    saved.emit("b");
    await tick();
    expect(seen).toEqual([1, "note a", 2, "b"]);
    expect(read).toHaveBeenCalledOnce();
    disconnect();
    await tick();
    expect(app.running("view")).toBe(false);
    link(server, app);
    await tick();
    expect(app.running("view")).toBe(true);
    expect(seen.slice(4)).toEqual([2, "note a"]);
  });
});

function bb() {
  const { kernel: server, errors } = quiet();
  const saved = new Map<string, unknown>();
  const list = cell<readonly Machine[]>([]);
  const running = cell<readonly { machine: string }[]>([]);
  server.offer(store, {
    async cell(key, schema, initial) {
      const parsed = schema.safeParse(saved.get(key));
      return cell(parsed.success ? parsed.data : initial, async (next) => {
        saved.set(key, next);
      });
    },
  });
  server.offer(machines, { list });
  server.offer(threads, { running });
  const gates = server.list(gate);
  return {
    server,
    errors,
    saved,
    running,
    gates,
    ask: (id: string | null, joining = false) =>
      gates.get().map((check) =>
        check({
          joining,
          machine: id === null ? null : { id, name: id },
        }),
      )[0],
    async connect(id: string, entry: ReturnType<typeof limitsHost>) {
      const host = quiet().kernel;
      await host.load("worker", entry);
      if (!list.get().some((machine) => machine.id === id))
        await list.set([...list.get(), { id, name: id }]);
      const disconnect = link(host, server, id);
      await tick();
      return disconnect;
    },
  };
}

describe("Concurrency Limit", () => {
  const go = { action: "proceed" };
  const full = (n: number, where: string) => ({
    action: "wait",
    reason: `${n} of ${n} running on ${where}`,
  });

  it("allows one until a machine reports, then uses and remembers its cores", async () => {
    const world = bb();
    await world.server.load("limits", limitsServer);
    await tick();
    await world.running.set([{ machine: "a" }]);
    const disconnect = await world.connect(
      "a",
      limitsHost(() => {
        throw Error("busy");
      }),
    );
    expect(world.ask("a")).toEqual(full(1, "host a"));
    disconnect();
    (
      await world.connect(
        "a",
        limitsHost(() => 2),
      )
    )();
    expect(world.ask("a")).toEqual(go);
    await world.running.set([{ machine: "a" }, { machine: "a" }]);
    expect(world.ask("a")).toEqual(full(2, "host a"));
    expect(world.saved.get("cores")).toEqual({ a: 2 });
  });

  it("retries a failed machine even when another connects first", async () => {
    const world = bb();
    await world.server.load("limits", limitsServer);
    let asked = 0;
    await world.connect(
      "a",
      limitsHost(() => {
        if (++asked === 1) throw Error("offline");
        return 4;
      }),
    );
    await world.connect(
      "b",
      limitsHost(() => 8),
    );
    expect(world.saved.get("cores")).toEqual({ b: 8 });
    await tick(1_000);
    expect(world.saved.get("cores")).toEqual({ a: 4, b: 8 });
    expect(asked).toBe(2);
  });

  it("wakes held turns when a limit, a machine or a running thread changes", async () => {
    const world = bb();
    await world.server.load("limits", limitsServer);
    await tick();
    const recheck = vi.fn();
    world.gates.subscribe(recheck);
    const app = quiet().kernel;
    link(world.server, app);
    await app.load(
      "panel",
      plugin({ limits }, ({ limits }) =>
        limits.configure({ overall: 0, machines: {} }),
      ),
    );
    await tick();
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(world.ask(null)).toEqual(full(0, "all hosts"));
    expect(world.ask(null, true)).toEqual(go);
    await world.running.set([{ machine: "a" }]);
    expect(recheck).toHaveBeenCalledTimes(2);
  });
});

describe("Keep Awake", () => {
  it("applies settings per machine and reapplies after failure or reconnect", async () => {
    const world = bb();
    await world.server.load("awake", awakeServer);
    const log: string[] = [];
    let broken = true;
    const worker = (id: string) =>
      plugin({}, (_, scope) =>
        scope.provide(inhibitor, {
          set(on) {
            if (id === "b" && on && broken) throw Error("no permission");
            log.push(id + ":" + on);
          },
        }),
      );
    const disconnect = await world.connect("a", worker("a"));
    await world.connect("b", worker("b"));
    const app = quiet().kernel;
    link(world.server, app);
    await app.load(
      "panel",
      plugin({ awake }, ({ awake }) =>
        awake.configure({ enabled: true, only: null }),
      ),
    );
    await tick();
    expect(log).toEqual(["a:false", "b:false", "a:true"]);
    broken = false;
    await tick(1_000);
    disconnect();
    await world.connect("a", worker("a"));
    expect(log.slice(3)).toEqual(["b:true", "a:true"]);
  });
});
