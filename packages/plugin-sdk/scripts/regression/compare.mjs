import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { drafts, capacity, retention } from "./hooks.mjs";
import { usage, retry } from "./scenarios.mjs";

const pkg = resolve(import.meta.dirname, "../..");
const root = resolve(pkg, "../..");
const {
  values: { base, head },
} = parseArgs({
  options: {
    base: { type: "string" },
    head: { type: "string", default: "HEAD" },
  },
});
if (!base) throw Error("Pass --base <commit> and optionally --head <commit>");
function git(...args) {
  return execFileSync("git", args, { cwd: root, maxBuffer: 64 * 1024 * 1024 });
}

async function snapshot(dir, ref) {
  const sha = git(
    "rev-parse",
    "--verify",
    "--end-of-options",
    ref + "^{commit}",
  )
    .toString()
    .trim();
  const tree = mkdtempSync(join(dir, sha.slice(0, 10) + "-"));
  const archive = git(
    "archive",
    sha,
    "packages/plugin-sdk/src",
    "plugins/provider-usage",
    "plugins/bb-guide/server.ts",
    "plugins/bb-guide/introduction.ts",
    "plugins/provider-retry",
    "plugins/drafts",
    "plugins/concurrency-limit",
    "plugins/storage-retention",
  );
  execFileSync("tar", ["-xf", "-", "-C", tree], { input: archive });
  const src = join(tree, "packages/plugin-sdk/src");
  const outfile = join(tree, "snapshot.mjs");
  await build({
    stdin: {
      contents: `
     export {default as guidePlugin} from "./plugins/bb-guide/server.ts";
     export { default as usagePlugin } from "./plugins/provider-usage/server.ts";
     export { default as retryPlugin } from "./plugins/provider-retry/server.ts";
     export { default as draftsPlugin } from "./plugins/drafts/server.ts";
     export { default as limitPlugin } from "./plugins/concurrency-limit/server.ts";
     export { default as retentionPlugin } from "./plugins/storage-retention/src/server.ts";
     export { makePluginAgentConfigurationContext, makeQueueEntry, makeMessageDispatchHookContext, makeThreadResponse } from "./packages/plugin-sdk/src/testing/fixtures.ts";
     export { createFakePluginHost } from "./packages/plugin-sdk/src/testing/fake-plugin-host.ts";
     export { testFactory } from "./packages/plugin-sdk/src/next.ts";
   `,
      resolveDir: tree,
    },
    alias: {
      "@get-bb/plugin-sdk/next": join(src, "next.ts"),
      "@get-bb/plugin-sdk": join(src, "index.ts"),
    },
    nodePaths: [join(pkg, "node_modules")],
    external: ["better-sqlite3", "hono", "cron-parser", "zod"],
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    conditions: ["source"],
    outfile,
  });
  console.log(ref, sha);
  return import(pathToFileURL(outfile).href);
}

async function guide({
  createFakePluginHost,
  testFactory,
  guidePlugin,
  makePluginAgentConfigurationContext,
}) {
  const skills = [
    "bb-cli",
    "bb-plugin-authoring",
    "skill-creator",
    "publish-a-plugin",
  ];
  const { bb, harness } = createFakePluginHost({
    pluginId: "bb-guide",
    agentSkillIds: skills,
  });
  try {
    await testFactory(guidePlugin)(bb);
    const trace = [];
    for (const settings of [
      {},
      { introduction: false, pluginAuthoring: false },
      { skills: false },
      { introduction: true, skills: true },
    ]) {
      await harness.behavior.setSettings(settings);
      const text = harness.registrations.instructionProvider({
        threadId: "t",
        projectId: "p",
      });
      const selected = await harness.behavior.resolveAgentConfiguration(
        makePluginAgentConfigurationContext(),
      );
      trace.push(text, selected.skills);
    }
    assert.ok(trace[0].includes("bb status"));
    assert.deepEqual(trace[1], skills);
    assert.equal(trace[2], null);
    assert.deepEqual(trace[5], []);
    return trace;
  } finally {
    await harness.dispose();
  }
}

const dir = mkdtempSync(join(pkg, ".replay-"));
try {
  const reference = await snapshot(dir, base);
  const candidate = await snapshot(dir, head);
  for (const scenario of [usage, retry, drafts, capacity, retention, guide]) {
    const expected = await scenario(reference);
    const actual = await scenario(candidate);
    console.log(
      "Comparing " + scenario.name + " (" + expected.length + " observations)",
    );
    assert.deepStrictEqual(actual, expected);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
