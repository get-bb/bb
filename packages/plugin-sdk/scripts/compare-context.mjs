import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { createFakePluginHost } from "../dist/testing/index.js";
import { createContextRuntime } from "../dist/internal/host-policy.js";
import { definePlugin } from "../dist/next.js";

const file = "../../apps/server/node_modules/cordis/lib/index.js";
const { Context } = await import(pathToFileURL(path.resolve(file)).href);
async function bundle(entry, platform) {
  const result = await build({
    ...(typeof entry === "string"
      ? { entryPoints: [entry] }
      : { stdin: entry }),
    bundle: true,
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
                  (specifier.split("/").slice(2).join("/") || "index") + ".js",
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
  const reader = definePlugin({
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
  const invoke = (_owner, _label, fn) => fn();
  const run = (_owner, fn) => fn();
  const noop = async () => {};
  const boot = [],
    reload = [];
  for (let iteration = 0; iteration < 11; iteration++) {
    const baseline = Registry !== ContextServices;
    const graph = new Registry(
      baseline
        ? invoke
        : {
            invoke,
            run,
            discard: noop,
            retire: noop,
            wake: noop,
            suspend: noop,
          },
    );
    let started = 0;
    async function install(id) {
      const entry = definePlugin({
        apply(ctx) {
          started++;
          ctx.provide(id + ":state", {
            async get() {
              return id;
            },
          });
        },
      });
      const plugin = {
        pluginId: id,
        stopping: new AbortController(),
        handle: {
          api: bb,
          products: () => bb[Symbol.for("@get-bb/plugin-sdk/test-products")],
        },
      };
      if (baseline) {
        const stage = graph.prepare(plugin, entry);
        await stage.apply();
        await graph.withdraw(id, noop);
        stage.commit();
      } else {
        const stage = await graph.stage(id, {
          entry,
          create: () => plugin,
          publish() {},
        });
        await stage.commit();
      }
    }
    const start = performance.now();
    for (let i = 0; i < size; i++) await install("p" + i);
    const loaded = performance.now();
    for (let i = 0; i < 8; i++) await install("p1");
    if (iteration >= 2) {
      boot.push(loaded - start);
      reload.push((performance.now() - loaded) / 8);
    }
    assert.equal(started, size + 8);
    for (let i = 0; i < size; i++) {
      if (baseline) await graph.withdraw("p" + i, noop);
      else await graph.remove("p" + i);
    }
  }
  await harness.dispose();
  const median = (values) =>
    Number(
      values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(3),
    );
  console.log({ size, label, coldMs: median(boot), reloadMs: median(reload) });
}

if (process.argv[2] === "--before") {
  const { ContextServices: Before } = await load({
    contents: await readFile(process.argv[3], "utf8"),
    resolveDir: path.dirname(path.resolve(registry)),
    loader: "ts",
  });
  for (const size of [18, 54]) {
    await measure(Before, "baseline", size);
    await measure(ContextServices, "trial", size);
  }
}
