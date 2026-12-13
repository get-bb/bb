import { Context, defineComponent } from "cordis";
import { it, expect, vi } from "vitest";

declare module "cordis" {
  interface Context {
    catalog: { read(): string };
    control: { read(): string };
  }
  interface Events {
    "catalog/changed"(version: string): void;
    "catalog/check"(): Promise<void>;
    "catalog/select"(): Promise<string | undefined>;
    "catalog/handle"(): string | undefined;
    "catalog/render"(next: () => string): string;
  }
}

it("reactivates one registered consumer on provision, withdrawal and reinstall, with fiber-owned subscriptions", async () => {
  const root = new Context();
  const history: string[] = [];
  const listener = vi.fn(),
    once = vi.fn();
  const reader = root.use({
    inject: ["catalog"],
    apply(ctx) {
      const current = ctx.catalog.read();
      history.push("started " + current);
      ctx.effect(() => () => {
        history.push("stopped " + current);
      });
      ctx.on("catalog/changed", listener);
      ctx.once("catalog/changed", once);
    },
  });
  await reader;
  expect(reader.isReady).toBe(false);
  const change = (version: string) => root.emit("catalog/changed", version);
  for (const version of ["a", "b"]) {
    const owner = root.use((ctx) => {
      ctx.provide("catalog", { read: () => version });
    });
    await owner;
    await reader;
    expect(reader.isReady).toBe(true);
    change(version);
    change(version);
    await owner.dispose();
    await reader;
    expect(reader.isReady).toBe(false);
    change("late");
  }
  expect(history).toEqual(["started a", "stopped a", "started b", "stopped b"]);
  expect(listener.mock.calls.flat()).toEqual(["a", "a", "b", "b"]);
  expect(once.mock.calls.flat()).toEqual(["a", "b"]);
  await reader.dispose();
});

it("dispatches cross-plugin hooks using native parallel, serial, bail and waterfall", async () => {
  const root = new Context();
  let finish!: () => void;
  const barrier = new Promise<void>((done) => {
    finish = done;
  });
  const calls: string[] = [];
  const first = root.use((ctx) => {
    ctx.on("catalog/check", async () => {
      await barrier;
      calls.push("finished");
    });
    ctx.on("catalog/select", async () => undefined);
    ctx.on("catalog/handle", () => "first");
    ctx.on("catalog/render", (next) => "a(" + next() + ")");
  });
  const second = root.use((ctx) => {
    ctx.on("catalog/check", async () => {
      calls.push("released");
      finish();
    });
    ctx.on("catalog/select", async () => "second");
    ctx.on("catalog/handle", () => "second");
    ctx.on("catalog/render", (next) => "b(" + next() + ")");
  });
  await Promise.all([first, second]);
  await root.parallel("catalog/check");
  expect(calls).toEqual(["released", "finished"]);
  expect(await root.serial("catalog/select")).toBe("second");
  expect(root.bail("catalog/handle")).toBe("first");
  expect(root.waterfall("catalog/render", () => "body")).toBe("a(b(body))");
  await first.dispose();
  expect(root.bail("catalog/handle")).toBe("second");
  await second.dispose();
  expect(root.bail("catalog/handle")).toBeUndefined();
});

it("distinguishes injection diagnostics from capability enforcement", async () => {
  const root = new Context();
  const host = root.use((ctx) => {
    ctx.provide("control", { read: () => "host only" });
  });
  await host;
  const inspect = (ctx: Context) => ({
    read: () => ctx.control.read(),
    lookup: () => ctx.get("control")?.read(),
    parent: () => ctx[Context.root].get("control")?.read(),
  });
  const probe = async (owner: Context) => {
    let access!: ReturnType<typeof inspect>;
    const fiber = owner.use((ctx) => {
      access = inspect(ctx);
    });
    await fiber;
    return { access, fiber };
  };
  const shared = await probe(root);
  expect(shared.access.read).toThrow();
  expect(shared.access.lookup()).toBe("host only");
  const isolated = await probe(root.isolate("control"));
  expect(isolated.access.lookup()).toBeUndefined();
  expect(isolated.access.parent()).toBe("host only");
  await Promise.all([shared.fiber.dispose(), isolated.fiber.dispose()]);
  await host.dispose();
});

it("characterizes native replacement: a rejected candidate loses the previous provider and retained methods still run", async () => {
  const root = new Context();
  const original = defineComponent({
    apply(ctx) {
      ctx.provide("catalog", { read: () => "old" });
    },
  });
  const owner = root.use(original);
  await owner;
  const retained = root.get("catalog")!;
  const failure = Error("candidate refused");
  const next = defineComponent({
    apply(ctx) {
      ctx.provide("catalog", { read: () => "candidate" });
      throw failure;
    },
  });
  expect(root.registry.replace(original, next)).toHaveLength(1);
  await expect(Promise.resolve(owner)).rejects.toThrow("candidate refused");
  expect(root.get("catalog")).toBeUndefined();
  expect(retained.read()).toBe("old");
  await owner.dispose();
});

it("characterizes isolation: an uncommitted service is hidden but its event listener is live", async () => {
  const root = new Context();
  const delivery = vi.fn();
  let unblock!: () => void;
  const gate = new Promise<void>((done) => {
    unblock = done;
  });
  const staging = root.isolate("catalog");
  let ready!: () => void;
  const started = new Promise<void>((done) => {
    ready = done;
  });
  const candidate = staging.use(async (ctx) => {
    ctx.provide("catalog", { read: () => "draft" });
    ctx.on("catalog/changed", delivery);
    ready();
    await gate;
  });
  await started;
  expect(root.get("catalog")).toBeUndefined();
  root.emit("catalog/changed", "live");
  unblock();
  await candidate;
  expect(staging.get("catalog")?.read()).toBe("draft");
  expect(delivery).toHaveBeenCalledWith("live");
  await candidate.dispose();
});

it("distinguishes set from replacement: fresh lookups change, captured references and listener lifetimes do not", async () => {
  const root = new Context();
  const provider = root.use((ctx) => {
    ctx.provide("catalog", { read: () => "initial" });
  });
  await provider;
  const start = vi.fn(),
    stop = vi.fn();
  let retained!: Context["catalog"];
  let current!: () => string;
  const consumer = root.inject(["catalog"], (ctx) => {
    start();
    retained = ctx.catalog;
    current = () => ctx.catalog.read();
    ctx.effect(() => stop);
  });
  await consumer;
  provider.ctx.set("catalog", { read: () => "new" });
  await consumer;
  expect(current()).toBe("new");
  expect(retained.read()).toBe("initial");
  expect(start).toHaveBeenCalledOnce();
  expect(stop).not.toHaveBeenCalled();
  await provider.dispose();
  expect(stop).toHaveBeenCalledOnce();
  await consumer.dispose();
});
