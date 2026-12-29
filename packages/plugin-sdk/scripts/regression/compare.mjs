import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import {
  drafts,
  capacity,
  retention,
  notificationLevels,
  retentionWorker,
  threadListPreferences,
} from "./hooks.mjs";
import {
  retentionPanel,
  automationLifecycle,
  workflowRuns,
} from "./installed.mjs";
import {
  repositoryWorkers,
  pullRequestStatus,
  gitWorkingTree,
} from "./repositories.mjs";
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
  const pluginApi =
    git("ls-tree", "--name-only", sha, "packages/plugin/src").length > 0;
  const archive = git(
    "archive",
    sha,
    "packages/plugin-sdk/src",
    ...(pluginApi ? ["packages/plugin/src"] : []),
    "plugins/push-notifications",
    "plugins/thread-list",
    "plugins/provider-usage",
    "plugins/bb-guide/server.ts",
    "plugins/bb-guide/introduction.ts",
    "plugins/provider-retry",
    "plugins/environment-project-checkout",
    "packages/environment-provider-host/src",
    "plugins/git",
    "plugins/github-pr-status",
    "plugins/environment-personal-workspace",
    "plugins/docs",
    "plugins/drafts",
    "plugins/concurrency-limit",
    "plugins/storage-retention",
    "plugins/automations",
    "plugins/workflows",
  );
  execFileSync("tar", ["-xf", "-", "-C", tree], { input: archive });
  const src = join(tree, "packages/plugin-sdk/src");
  const outfile = join(tree, "snapshot.mjs");
  await build({
    stdin: {
      contents: `
     export {default as gitServer} from "./plugins/git/server.ts";
     export {makeWorkspaceStatus} from "./plugins/git/testing.ts";
     export {gitPatchKey} from "./plugins/git/contract.ts";
     export {default as gitHost} from "./plugins/git/host.ts";
     export {default as prServer} from "./plugins/github-pr-status/server.ts";
     export {default as prHost} from "./plugins/github-pr-status/host.ts";
     export {default as workflowPlugin} from "./plugins/workflows/src/server.ts";
     export {createRun as createWorkflowRun} from "./plugins/workflows/src/data.ts";
     export {DEFAULT_WORKFLOW_SETTINGS} from "./plugins/workflows/src/settings.ts";
     export {default as automationPlugin} from "./plugins/automations/src/server.ts";
     export {default as threadListPlugin} from "./plugins/thread-list/server.ts";
     export {default as pushPlugin} from "./plugins/push-notifications/server.ts";
     export {default as guidePlugin} from "./plugins/bb-guide/server.ts";
     export { default as usagePlugin } from "./plugins/provider-usage/server.ts";
     export { default as retryPlugin } from "./plugins/provider-retry/server.ts";
     export { default as checkoutPlugin } from "./plugins/environment-project-checkout/server.ts";
     export { default as folderPlugin } from "./plugins/environment-personal-workspace/server.ts";
     export { createDocsPlugin } from "./plugins/docs/server.ts";
     export { default as draftsPlugin } from "./plugins/drafts/server.ts";
     export { default as limitPlugin } from "./plugins/concurrency-limit/server.ts";
     export { default as retentionHost } from "./plugins/storage-retention/src/host.ts";
     export { experimental_createHostEntryHarness as createWorker } from "./packages/plugin-sdk/src/testing/host.ts";
     export { default as retentionPlugin } from "./plugins/storage-retention/src/server.ts";
     export { makeHostResponse,makePluginAgentConfigurationContext, makeQueueEntry, makeMessageDispatchHookContext, makeThreadResponse } from "./packages/plugin-sdk/src/testing/fixtures.ts";
     export { createFakePluginHost } from "./packages/plugin-sdk/src/testing/fake-plugin-host.ts";
     export { definePlugin } from "./packages/plugin-sdk/src/next.ts";
     import { testFactory as previewFactory } from "./packages/plugin-sdk/src/next.ts";
     ${
       pluginApi
         ? `import { startPlugin } from "./packages/plugin/src/${existsSync(join(tree, "packages/plugin/src/bb-only/testing")) ? "bb-only/" : ""}testing/index.ts";
     export const testFactory = (plugin) =>
       plugin.apiVersion === "plugin.1"
         ? async (bb) => {
             const { stop } = await startPlugin(plugin, { bb });
             bb.onDispose(stop);
           }
         : previewFactory(plugin);`
         : "export const testFactory = previewFactory;"
     }
   `,
      resolveDir: tree,
    },
    alias: {
      ...Object.fromEntries(
        [
          "progress",
          "remove-tree",
          "git",
          "git-types",
          "workspace-git",
          "branch-options",
        ].map((name) => [
          "bb-environment-provider-host/" + name,
          join(tree, "packages/environment-provider-host/src/" + name + ".ts"),
        ]),
      ),
      ...(pluginApi
        ? Object.fromEntries(
            ["server", "host", "process", "experimental", "index"].map(
              (entry) => [
                entry === "index"
                  ? "@get-bb/plugin"
                  : "@get-bb/plugin/" + entry,
                join(tree, "packages/plugin/src", entry + ".ts"),
              ],
            ),
          )
        : {}),
      "@get-bb/plugin-sdk/internal": join(src, "internal"),
      "@get-bb/plugin-sdk/testing": join(src, "testing/index.ts"),
      "@get-bb/plugin-sdk/provider-bridge": join(src, "provider-bridge.ts"),
      "@get-bb/plugin-sdk/host": join(src, "host.ts"),
      "@get-bb/plugin-sdk/process": join(src, "process.ts"),
      "@get-bb/plugin-sdk/next": join(src, "next.ts"),
      "@get-bb/plugin-sdk": join(src, "index.ts"),
    },
    banner: {
      js: 'import { createRequire as replayRequire } from "node:module"; const require = replayRequire(import.meta.url);',
    },
    nodePaths: [
      join(pkg, "node_modules"),
      join(root, "plugins/push-notifications/node_modules"),
      join(root, "plugins/git/node_modules"),
      join(root, "plugins/workflows/node_modules"),
      join(root, "plugins/docs/node_modules"),
      join(root, "packages/plugins/node_modules"),
    ],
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

const CHECKOUT = "svc.environment-project-checkout.checkout.";

async function projectCheckout({
  checkoutPlugin,
  createFakePluginHost,
  testFactory,
}) {
  const trace = [];
  const progress = (operationId, text) =>
    harness.experimental_emitHostSignal(
      "machine",
      checkoutPlugin.apiVersion === "plugin.1"
        ? CHECKOUT + "progress"
        : "progress",
      { operationId, text, type: "step", status: "started" },
    );
  const { bb, harness } = createFakePluginHost({
    pluginId: "environment-project-checkout",
    sdk: {
      environments: {
        list: async ({ hostId, path }) => {
          trace.push([hostId, path]);
          return [
            {
              id: "existing",
              status: "ready",
              environmentProviderId: "project-checkout",
            },
          ];
        },
      },
      threads: {
        list: async ({ environmentId }) => {
          trace.push(environmentId);
          return [{ status: "active" }];
        },
      },
    },
    experimental_callHostRpc: async ({ method, input, hostId }) => {
      trace.push([method.replace(CHECKOUT, ""), input, hostId]);
      await progress("another", "unrelated");
      await progress(input.operationId, "attaching");
      return {
        status: "attached",
        path: input.path,
        branchName: "main",
        mergeBaseBranch: null,
      };
    },
  });
  try {
    const apply =
      typeof checkoutPlugin === "function"
        ? checkoutPlugin
        : testFactory(checkoutPlugin);
    await apply(bb);
    const provider =
      harness.registrations.environmentProviders.get("project-checkout");
    const request = {
      host: { id: "machine" },
      projectCheckout: { path: "/work", ownsPath: false },
      inputs: {},
    };
    const decision = await provider.validate({
      ...request,
      inputs: { branch: { kind: "existing", name: "main" } },
    });
    assert.equal(decision.action, "refuse");
    trace.push(decision);
    const result = await provider.create({
      ...request,
      attempt: 1,
      pathKey: "sample",
      signal: new AbortController().signal,
      report: { step: (text) => trace.push(text) },
    });
    trace.push(result);
    await progress("sample#1", "late");
    assert.deepEqual(trace.slice(0, 3), [
      ["machine", "/work"],
      ["machine", "/work"],
      "existing",
    ]);
    assert.deepEqual(trace.slice(4), [
      [
        "attach",
        { operationId: "sample#1", path: "/work", branch: null },
        "machine",
      ],
      "attaching",
      { status: "created", ownsPath: false, path: "/work" },
    ]);
    return trace;
  } finally {
    await harness.dispose();
  }
}

async function personalFolder({
  folderPlugin,
  createFakePluginHost,
  testFactory,
}) {
  const trace = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "environment-personal-workspace",
    experimental_callHostRpc: async ({ method: wire, input, hostId }) => {
      const method =
        {
          "svc.environment-personal-workspace.folders.create":
            "createWorkspace",
          "svc.environment-personal-workspace.folders.remove":
            "removeWorkspace",
        }[wire] ?? wire;
      trace.push([method, input, hostId]);
      return method === "createWorkspace"
        ? { path: "/sample" }
        : { removed: true };
    },
  });
  try {
    const apply =
      typeof folderPlugin === "function"
        ? folderPlugin
        : testFactory(folderPlugin);
    await apply(bb);
    const provider =
      harness.registrations.environmentProviders.get("personal-workspace");
    assert.equal(provider.apiVersion, 2);
    const request = { pathKey: "sample", signal: new AbortController().signal };
    const created = await provider.create({ ...request, host: { id: "h" } });
    assert.deepEqual(created, {
      status: "created",
      ownsPath: true,
      path: "/sample",
    });
    trace.push(created);
    const absent = await provider.remove({
      ...request,
      hostId: null,
      path: null,
    });
    assert.equal(absent.status, "failed");
    trace.push(absent);
    const removed = await provider.remove({
      ...request,
      hostId: "h",
      path: created.path,
    });
    assert.deepEqual(removed, { status: "removed" });
    trace.push(removed);
    assert.deepEqual(trace[0], ["createWorkspace", { pathKey: "sample" }, "h"]);
    assert.deepEqual(trace[3], [
      "removeWorkspace",
      { pathKey: "sample", path: "/sample" },
      "h",
    ]);
    return trace;
  } finally {
    await harness.dispose();
  }
}

async function docsHttp({
  createDocsPlugin,
  createFakePluginHost,
  testFactory,
}) {
  const { bb, harness } = createFakePluginHost({ pluginId: "docs" });
  try {
    await testFactory(createDocsPlugin(() => () => {}))(bb);
    const routes = harness.registrations.httpRoutes.map(
      ({ method, path, auth }) => [method, path, auth],
    );
    assert.deepEqual(
      routes,
      [
        "/list",
        "/read",
        "/write",
        "/mkdir",
        "/move",
        "/remove",
        "/sync/snapshot",
        "/sync/apply",
      ].map((path) => ["POST", path, "token"]),
    );
    const trace = [routes];
    for (const [body, code] of [
      ["{", "invalid_json"],
      ["false", "invalid_input"],
    ]) {
      const response = await harness.fetchHttp("POST", "/list", { body });
      const result = await response.json();
      assert.equal(response.status, 400);
      assert.equal(result.error.code, code);
      trace.push(result);
    }
    return trace;
  } finally {
    await harness.dispose();
  }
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

async function resources({ createFakePluginHost, definePlugin, testFactory }) {
  const { bb, harness } = createFakePluginHost({ pluginId: "resources" });
  const trace = [];
  const controller = new AbortController();
  const route = { hostId: "h", signal: controller.signal };
  const calls = [
    ["threads.send", "threadId", "t"],
    ["threads.queuedMessages.send", "threadId", "t"],
    ["threads.queue.list", "threadId", "t"],
    ["threads.queuedMessages.list", "threadId", "t"],
    ["projects.branches", "projectId", "p"],
    ["environments.experimental_repos", "environmentId", "e"],
    ["hosts.experimental_providerCliInstallJobs.wait", "hostId", "h"],
    ["terminals.output", "terminalId", "s"],
    ["providers.models", "providerId", "demo"],
    ["providers.models", "providerId", undefined],
  ];
  for (const method of new Set(calls.map(([name]) => name))) {
    harness.sdk.stub(method, async ({ signal, ...input }) => {
      const [name, key, id] = calls[trace.length];
      assert.equal(name, method);
      assert.equal(input[key], id);
      trace.push([method, input, signal?.aborted]);
      return input;
    });
  }
  let ctx;
  const entry = definePlugin({
    inject: [
      "threads",
      "projects",
      "environments",
      "hosts",
      "terminals",
      "providers",
    ],
    apply(context) {
      ctx = context;
    },
  });
  try {
    await testFactory(entry)(bb);
    const { threads, projects, environments, hosts, terminals, providers } =
      ctx;
    const legacy = "byId" in threads;
    const job = { jobId: "install" };
    const output = { sinceSeq: 12 };
    if (legacy) {
      const thread = threads.byId("t");
      await thread.send("hello");
      await thread.queue.send("q", "steer");
      await threads.queue.list({ threadId: "t" });
      await thread.queue.list();
      await projects.byId("p").branches(route);
      await environments.byId("e").repos();
      await hosts.byId("h").providerCli.jobs.wait(job);
      await terminals.byId("s").output(output);
      await providers.byId("demo").models(route);
    } else {
      await threads.send("t", "hello");
      await threads.queue.send("t", "q", "steer");
      await threads.queue.list({ threadId: "t" });
      await threads.queue.list("t");
      await projects.branches("p", route);
      await environments.repos("e");
      await hosts.providerCli.jobs.wait("h", job);
      await terminals.output("s", output);
      await providers.models("demo", route);
    }
    await providers.models(route);
    controller.abort();
    await assert.rejects(
      legacy
        ? projects.byId("p").branches(route)
        : projects.branches("p", route),
      { name: "AbortError" },
    );
    assert.equal(trace.length, calls.length);
    assert.equal(trace[1][1].mode, "steer");
    assert.equal(trace[1][1].queuedMessageId, "q");
    return trace;
  } finally {
    await harness.dispose();
  }
}

const dir = mkdtempSync(join(pkg, ".replay-"));
try {
  const reference = await snapshot(dir, base);
  const candidate = await snapshot(dir, head);
  for (const scenario of [
    usage,
    retry,
    drafts,
    notificationLevels,
    threadListPreferences,
    projectCheckout,
    personalFolder,
    docsHttp,
    capacity,
    retention,
    retentionWorker,
    retentionPanel,
    automationLifecycle,
    repositoryWorkers,
    gitWorkingTree,
    pullRequestStatus,
    workflowRuns,
    guide,
    resources,
  ]) {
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
