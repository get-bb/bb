import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import {
  createFakePluginHost,
  makeTurnFailedEvent,
} from "../dist/testing/index.js";
import { createContextRuntime } from "../dist/internal/host-policy.js";
import { defineComponent } from "../dist/next.js";

const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== "--cordis"))
  throw Error(
    "Usage: node scripts/compare-context.mjs [--cordis path/to/context-services.ts]",
  );
const file = "../../tests/cordis-trial/node_modules/cordis/lib/index.js";
const { Context } = await import(pathToFileURL(path.resolve(file)).href);
async function bundle(entry, platform) {
  const result = await build({
    ...(typeof entry === "string"
      ? { entryPoints: [entry] }
      : { stdin: entry }),
    bundle: true,
    nodePaths: [path.resolve("../../tests/cordis-trial/node_modules")],
    platform,
    minify: true,
    format: "esm",
    write: false,
    plugins: [
      {
        name: "use-local-sdk",
        setup(b) {
          b.onResolve(
            { filter: /^@get-bb\/plugin-sdk(\/.*)?$/ },
            ({ path: specifier }) => ({
              path: pathToFileURL(
                path.resolve(
                  "dist",
                  (specifier
                    .split("/")
                    .slice(2)
                    .join("/")
                    .replace(/^next\//, "next-") || "index") + ".js",
                ),
              ).href,
              external: true,
            }),
          );
        },
      },
    ],
  });
  return result.outputFiles[0].contents;
}
async function load(p) {
  const code = await bundle(p, "node");
  return import(
    "data:text/javascript;base64," + Buffer.from(code).toString("base64")
  );
}
const registry = "../../apps/server/src/services/plugins/context-services.ts";
const { ContextServices } = await load(registry);
const { default: provider } = await load(
  "../../plugins/provider-retry/server.ts",
);
const token = "provider-retry:decisions";
function instance(pluginId) {
  const { bb, harness } = createFakePluginHost({ pluginId });
  const stopping = new AbortController();
  return {
    pluginId,
    stopping,
    released: new AbortController(),
    harness,
    handle: {
      api: bb,
      products: () => bb[Symbol.for("@get-bb/plugin-sdk/test-products")],
      registerRpc: (...a) => bb.rpc.register(...a),
    },
    async close() {
      stopping.abort();
      await harness.dispose();
    },
  };
}
function server() {
  const live = new Map();
  const graph = new ContextServices({
    invoke: async (_owner, _label, run) => run(),
    run: async (_owner, factory) => factory(),
    discard: (plugin) => plugin.close(),
    retire: (plugin) => plugin.close(),
    async suspend(id) {
      await live.get(id).close();
      live.delete(id);
    },
    wake() {},
  });
  return {
    async mount(p, entry) {
      const stage = await graph.stage(p.pluginId, {
        entry,
        create: () => p,
        publish: (plugin) => live.set(plugin.pluginId, plugin),
      });
      await stage.commit();
      return !!stage.candidate;
    },
    async remove(p) {
      await graph.remove(p.pluginId);
      await p.close();
      live.delete(p.pluginId);
    },
    ready: () => graph.ready("consumer"),
  };
}
function cordis() {
  const root = new Context();
  const fibers = new Map();
  return {
    async mount(p, entry) {
      const deps = Object.values(entry.inject).filter(
        (key) => !key.startsWith("@bb/"),
      );
      if (deps.some((key) => !root.get(key))) return false;
      const fiber = root.inject(deps, async (scope) => {
        const signal = p.stopping.signal;
        scope.effect(() => () => p.close());
        await entry.apply(p.handle.api, {
          signal,
          runtime: createContextRuntime(
            p.handle.api,
            signal,
            p.handle.products(),
            entry.inject,
          ),
          products: p.handle.products(),
          get: (key) => scope.get(key),
          publish(key, methods, { contract, handlers, options }) {
            const bound = Object.fromEntries(
              Object.entries(methods).map(([name, fn]) => [
                name,
                (...args) => {
                  signal.throwIfAborted();
                  return fn(signal, ...args);
                },
              ]),
            );
            scope.provide(key, bound);
            p.handle.registerRpc(contract, handlers, options);
          },
        });
      });
      await fiber;
      fibers.set(p, fiber);
      return true;
    },
    async remove(p, child) {
      await fibers.get(p).dispose();
      await fibers.get(child);
      await fibers.get(child).dispose();
    },
    ready: () => !!root.get(token),
  };
}
for (const runtime of [server, cordis]) {
  const graph = runtime();
  let current,
    cleanups = 0;
  const reader = defineComponent({
    inject: { decisions: token },
    apply(ctx) {
      assert.equal("storage" in ctx, false);
      current = ctx.decisions;
      ctx.effect(() => () => {
        cleanups++;
      });
    },
  });
  for (let i = 1; i <= 2; i++) {
    const parent = instance("provider-retry"),
      child = instance("consumer");
    assert.equal(await graph.mount(child, reader), false);
    assert.equal(await graph.mount(parent, provider), true);
    assert(graph.ready());
    assert.equal(await graph.mount(child, reader), true);
    const held = current;
    assert.equal(await held.getDecision("t"), null);
    assert.equal(
      await parent.harness.callRpc("decision.get", { threadId: "t" }),
      null,
    );
    await graph.remove(parent, child);
    assert.equal(graph.ready(), false);
    assert.equal(cleanups, i);
    await assert.rejects(async () => held.getDecision("t"));
  }
  console.log(runtime.name, "two activation/withdrawal cycles passed");
}
async function sharedReader() {
  const { diagnostics, serverReader } = await load(
    "../../tests/cordis-trial/native-retry.ts",
  );
  const graph = server();
  const owner = instance("provider-retry"),
    reader = instance("reader");
  const seen = [];
  try {
    assert(await graph.mount(owner, diagnostics));
    assert(
      await graph.mount(
        reader,
        serverReader((value) => seen.push(value.requestId)),
      ),
    );
    async function failure(requestId) {
      const outcome = await owner.harness.emitThreadEvent(
        "turn.failed",
        makeTurnFailedEvent({ requestId, threadId: "test" }),
      );
      assert.deepEqual(outcome.errors, []);
      await new Promise((resolve) => setImmediate(resolve));
    }
    await failure("one");
    assert.deepEqual(seen, ["one"]);
    await graph.remove(reader);
    await failure("two");
    assert.deepEqual(seen, ["one"]);
    assert.equal(owner.harness.realtimeSignals.length, 2);
    console.log(
      "native shared reader: declared injection, event and disposal passed",
    );
  } finally {
    await graph.remove(owner);
  }
}
await sharedReader();

for (const entry of [file, "src/next.ts"]) {
  const code = await bundle(entry, "browser");
  console.log(
    path.basename(entry),
    code.length,
    "minified",
    gzipSync(code).length,
    "gzip",
  );
}

async function measure(Registry, label, size) {
  const { bb, harness } = createFakePluginHost({ pluginId: "measure" });
  const samples = {
    installAll: [],
    replaceOne: [],
    replaceDiamond: [],
    rejectDiamond: [],
  };
  const noop = async () => {};
  const median = (values) =>
    Number(
      values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(3),
    );
  for (let iteration = 0; iteration < 11; iteration++) {
    const graph = new Registry({
      invoke: (_owner, _label, fn) => fn(),
      run: (_owner, fn) => fn(),
      discard: noop,
      retire: noop,
      wake: noop,
      suspend: noop,
    });
    let started = 0,
      read;
    function source(id, version = 0) {
      const inject =
        id === "p2" || id === "p3"
          ? { input: "p1:state" }
          : id === "p4"
            ? { a: "p2:state", b: "p3:state" }
            : {};
      const entry = defineComponent({
        inject,
        async apply(ctx) {
          started++;
          const get = ctx.a
            ? async () => [await ctx.a.get(), await ctx.b.get()]
            : ctx.input
              ? () => ctx.input.get()
              : async () => version;
          if (ctx.a && (await get())[0] === -1) throw Error("rejected leaf");
          ctx.provide(id + ":state", { get });
        },
      });
      return {
        entry,
        create: () => ({
          pluginId: id,
          stopping: new AbortController(),
          released: new AbortController(),
          handle: {
            api: bb,
            products: () => bb[Symbol.for("@get-bb/plugin-sdk/test-products")],
          },
        }),
        publish() {},
      };
    }
    async function install(id, version) {
      const stage = await graph.stage(id, source(id, version));
      await stage.commit();
    }
    async function sample(kind, count, expected, fn) {
      const before = started;
      const time = performance.now();
      for (let i = 0; i < count; i++) await fn(i);
      if (iteration >= 2)
        samples[kind].push(
          (performance.now() - time) / (kind === "installAll" ? 1 : count),
        );
      assert.equal(started - before, expected);
    }
    await sample("installAll", size, size, (i) => install("p" + i));
    await sample("replaceOne", 8, 8, (i) => install("p0", i));
    await sample("replaceDiamond", 8, 32, (i) => install("p1", i + 1));
    await sample("rejectDiamond", 8, 32, () =>
      assert.rejects(install("p1", -1), /rejected leaf/),
    );
    const probe = await graph.stage("probe", {
      ...source("probe"),
      entry: defineComponent({
        inject: { pair: "p4:state" },
        apply(ctx) {
          read = ctx.pair.get;
        },
      }),
    });
    await probe.commit();
    assert.deepEqual(await read(), [8, 8]);
    if (iteration === 10) {
      async function moveProbe(fail) {
        const candidate = await graph.stage("probe", {
          ...source("probe"),
          entry: defineComponent({
            inject: { single: "p0:state" },
            apply(ctx) {
              if (fail) throw Error("failed rewire");
              read = ctx.single.get;
            },
          }),
        });
        await candidate.commit();
      }
      await assert.rejects(moveProbe(true), /failed rewire/);
      await install("p1", 9);
      assert.deepEqual(await read(), [9, 9]);
      await moveProbe(false);
      await graph.remove("p1");
      assert.equal(graph.describe("p4").state, "waiting");
      assert.equal(await read(), 7);
      await install("p0", 10);
      assert.equal(await read(), 10);
      await graph.remove("p0");
      assert.equal(graph.describe("probe").state, "waiting");
    }
    for (const id of [...graph.ids()]) await graph.remove(id);
  }
  await harness.dispose();
  console.log({
    size,
    label,
    ...Object.fromEntries(
      Object.entries(samples).map(([name, values]) => [name, median(values)]),
    ),
  });
}

if (args.length) {
  const { ContextServices: Loader } = await load({
    contents: await readFile(args[1], "utf8"),
    resolveDir: path.dirname(path.resolve(registry)),
    loader: "ts",
  });
  for (const size of [18, 54]) {
    await measure(Loader, "Cordis", size);
    await measure(ContextServices, "native", size);
  }
}
