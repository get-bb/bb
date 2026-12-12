import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { createFakePluginHost } from "../dist/testing/index.js";
import { createContextRuntime } from "../dist/internal/host-policy.js";
import { definePlugin } from "../dist/next.js";

const file = process.argv[2];
if (!file) throw Error("Pass an isolated cordis 4.0.0-rc.12 entry");
const { Context } = await import(pathToFileURL(path.resolve(file)).href);
async function bundle(entry, platform) {
  const result = await build({
    entryPoints: [entry],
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
const { ContextServices } = await load(
  "../../apps/server/src/services/plugins/context-services.ts",
);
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
function native() {
  const graph = new ContextServices(async (_owner, _label, run) => run());
  return {
    async mount(p, entry) {
      const stage = graph.prepare(p, entry);
      if (stage.pending) return false;
      await stage.apply();
      stage.commit();
      return true;
    },
    async remove(p, child) {
      await graph.withdraw(p.pluginId, async (id) => {
        assert.equal(id, child.pluginId);
        await child.close();
      });
      await p.close();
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
      const fiber = await root.inject(deps, async (scope) => {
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
      fibers.set(p, fiber);
      return true;
    },
    async remove(p, child) {
      await fibers.get(p).dispose();
      await fibers.get(child).await();
      await fibers.get(child).dispose();
    },
    ready: () => !!root.get(token),
  };
}
for (const runtime of [native, cordis]) {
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
