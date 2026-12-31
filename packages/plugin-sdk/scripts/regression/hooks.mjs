import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  writeFile,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

function namedTags(harness) {
  return harness.experimental_rpcInvalidations.map((tags) =>
    tags.filter((tag) => !tag.startsWith("svc.")),
  );
}

export async function drafts({
  draftsPlugin,
  createFakePluginHost,
  testFactory,
  makeMessageDispatchHookContext: dispatch,
  makeQueueEntry,
}) {
  const { bb, harness } = createFakePluginHost({ pluginId: "drafts" });
  try {
    const apply =
      typeof draftsPlugin === "function"
        ? draftsPlugin
        : testFactory(draftsPlugin);
    await apply(bb);
    const ask = harness.registrations.hooks["message.dispatch"];
    const draft = makeQueueEntry({
      id: "draft",
      waitingOn: { kind: "plugin", pluginId: "drafts", reason: "Draft" },
    });
    const plain = makeQueueEntry({ id: "plain", waitingOn: null });
    const tagged = (pluginId) => ({
      experimental_submission: { pluginId, data: { kind: "draft" } },
    });
    const results = [];
    for (const input of [
      {},
      tagged("other"),
      tagged("drafts"),
      { queuedMessages: [draft, plain] },
      { queuedMessages: [plain, draft] },
    ]) {
      results.push(await ask(dispatch(input)));
    }
    const proceed = { action: "proceed" };
    const wait = { action: "wait", reason: "Draft" };
    assert.deepEqual(results, [proceed, proceed, wait, wait, proceed]);
    return results;
  } finally {
    await harness.dispose();
  }
}

export async function capacity({
  limitPlugin,
  createFakePluginHost,
  testFactory,
  makeMessageDispatchHookContext: dispatch,
  makeThreadResponse,
}) {
  const trace = [];
  let full = true;
  const { bb, harness } = createFakePluginHost({
    pluginId: "concurrency-limit",
    sdk: {
      hosts: { list: async () => [] },
      threads: {
        listRunning: async () => {
          trace.push("read");
          return full ? [{ id: "running", hostId: "local" }] : [];
        },
      },
    },
  });
  try {
    await testFactory(limitPlugin)(bb);
    const ask = harness.registrations.hooks["message.dispatch"];
    trace.push(await harness.callRpc("getConfiguration"));
    await harness.callRpc("setConfiguration", {
      globalLimit: 1,
      hostOverrides: [],
    });
    const saved = await harness.callRpc("getConfiguration");
    assert.equal(saved.globalLimit, 1);
    // The new API also sends events under its own channel names.
    const signals = harness.realtimeSignals.filter(
      ({ channel }) => !channel.startsWith("svc."),
    );
    assert.equal(signals.length, 1);
    trace.push(saved, signals[0]);
    trace.push(await bb.storage.kv.get("configuration"), harness.recheckCount);
    assert.equal(harness.recheckCount, 1);
    const decide = async (input, action) => {
      const answer = await ask(dispatch(input));
      assert.equal(answer.action, action);
      trace.push(answer);
    };
    await decide({ attempt: "join-turn" }, "proceed");
    await decide({}, "wait");
    full = false;
    const thread = makeThreadResponse({ id: "running", status: "idle" });
    const event = await harness.behavior.emitThreadEvent("thread.idle", {
      thread,
      lastAssistantText: null,
    });
    assert.deepEqual(event.errors, []);
    trace.push(harness.recheckCount);
    assert.equal(harness.recheckCount, 2);
    await decide({}, "proceed");
    assert.equal(trace.filter((value) => value === "read").length, 2);
    return trace;
  } finally {
    await harness.dispose();
  }
}

export async function retention({
  retentionPlugin,
  createFakePluginHost,
  testFactory,
  makeThreadResponse,
}) {
  const trace = [];
  const thread = { threadId: "old", projectId: "project" };
  const file = Uint8Array.of(1, 2, 3);
  const held = Promise.withResolvers();
  let deleted = false;
  const { bb, harness } = createFakePluginHost({
    pluginId: "storage-retention",
    sdk: {
      threads: {
        list: async () => [
          makeThreadResponse({
            id: thread.threadId,
            projectId: thread.projectId,
            archivedAt: 1,
            deletedAt: deleted ? 2 : null,
          }),
        ],
        delete: async (input) => {
          trace.push(["delete", input]);
          deleted = true;
          return { ok: true };
        },
        experimental_export: async ({ threadId }) => {
          assert.equal(threadId, thread.threadId);
          trace.push(["export", { threadId }]);
          await held.promise;
          return file;
        },
        experimental_import: async ({ file }) => {
          trace.push(["import", Array.from(file)]);
          return { threadId: thread.threadId, rows: 1 };
        },
      },
    },
  });
  let current = harness;
  const apply = testFactory(retentionPlugin);
  try {
    await apply(bb);
    await harness.callRpc("configure", {
      archiveAfterDays: null,
      coldStoreAfterDays: 30,
      deleteAfterDays: null,
    });
    await harness.runSchedule("retention");
    const decide = async (input, action) => {
      const answer =
        await current.registrations.hooks["thread.delete_finalize"](input);
      assert.deepEqual(answer, { action });
      trace.push([input.threadId, action]);
    };
    await decide({ ...thread, threadId: "other" }, "proceed");
    await decide(thread, "wait");
    await assert.rejects(
      harness.reload(async (candidate) => {
        await apply(candidate);
        throw Error("roll back candidate");
      }),
      /roll back candidate/,
    );
    await decide(thread, "wait");
    held.resolve();
    for (let i = 0; ; i++) {
      const { threads } = await harness.callRpc("coldThreads", {
        projectId: null,
        search: null,
        limit: 5,
        after: null,
      });
      if (threads[0]?.state === "stored") break;
      if (i >= 200) throw Error("Cold export never completed");
      await delay(10);
    }
    await decide(thread, "proceed");
    current = (await harness.reload(apply)).harness;
    await assert.rejects(bb.storage.kv.get("policy"), /stale API handle/);
    await decide(thread, "proceed");
    const restored = await current.callRpc("restoreColdThread", {
      threadId: thread.threadId,
    });
    assert.deepEqual(restored, {
      threadId: thread.threadId,
      restoredThreadIds: [thread.threadId],
    });
    trace.push(["restore", restored]);
    assert.equal(trace.filter(([name]) => name === "export").length, 1);
    assert.deepEqual(
      trace.find(([name]) => name === "import"),
      ["import", Array.from(file)],
    );
    return trace;
  } finally {
    held.resolve();
    await current.dispose();
  }
}

export async function retentionWorker({ retentionHost, createWorker }) {
  const rootPath = await mkdtemp(join(tmpdir(), "bb-retention-replay-"));
  const worker = createWorker(retentionHost);
  const prefix =
    retentionHost.apiVersion === "plugin.1"
      ? "svc.bb--storage-retention.machine."
      : "";
  const trash = ".bb-trash-fixture";
  const discard = { rootPath, names: [trash], recreate: false };
  try {
    await mkdir(join(rootPath, trash));
    const marker = join(rootPath, trash, "marker");
    await writeFile(marker, "keep until committed");
    await writeFile(join(rootPath, "neighbor"), "untouched");
    await assert.rejects(
      worker.experimental_call(prefix + "discard", {
        ...discard,
        names: [".."],
      }),
      /Invalid storage entry/,
    );
    await assert.rejects(
      worker.experimental_call(prefix + "discard", discard, {
        signal: AbortSignal.abort(),
      }),
      { name: "AbortError" },
    );
    const kept = await readFile(marker, "utf8");
    assert.equal(kept, "keep until committed");
    assert.equal(worker.experimental_getRetainedWorkerLeaseCount(), 0);
    const result = await worker.experimental_call(prefix + "discard", discard);
    assert.deepEqual(result, { removed: [trash] });
    const held = worker.experimental_getRetainedWorkerLeaseCount();
    assert.equal(held, 1);
    for (
      let i = 0;
      i < 500 && worker.experimental_getRetainedWorkerLeaseCount();
      i++
    )
      await delay(10);
    const leases = worker.experimental_getRetainedWorkerLeaseCount();
    assert.equal(leases, 0);
    const remaining = await readdir(rootPath);
    assert.deepEqual(remaining, ["neighbor"]);
    const neighbor = await readFile(join(rootPath, "neighbor"), "utf8");
    assert.equal(neighbor, "untouched");
    await worker.experimental_dispose();
    await assert.rejects(
      worker.experimental_call(prefix + "homeDirectory", null),
      /disposed/,
    );
    return [
      Object.keys(retentionHost.contract).map((name) =>
        name.slice(prefix.length),
      ),
      kept,
      result,
      held,
      leases,
      remaining,
      neighbor,
      worker.experimental_lifecycleSignal.aborted,
    ];
  } finally {
    await worker.experimental_dispose();
    await rm(rootPath, { recursive: true, force: true });
  }
}

function withoutArchivedPreference(snapshot) {
  const { threadLifecycles, showArchived, ...preferences } =
    snapshot.preferences;
  if (threadLifecycles === undefined) assert.equal(showArchived, false);
  else assert.deepEqual(threadLifecycles, ["active"]);
  return { ...snapshot, preferences };
}

export async function threadListPreferences({
  threadListPlugin,
  createFakePluginHost,
  testFactory,
}) {
  const key = "organizationMode";
  const { bb, harness } = createFakePluginHost({
    pluginId: "my-sidebar",
    sdk: {
      system: {
        uiPreferences: {
          list: async () => ({
            preferences: {
              "sidebar.chronologicalSort": { revision: 1, value: "created" },
            },
          }),
        },
      },
    },
  });
  try {
    await testFactory(threadListPlugin)(bb);
    const read = () => harness.callRpc("listPreferences", null);
    const before = await read();
    assert.equal(before.preferences[key], "chronological");
    assert.equal(before.preferences.chronologicalSort, "created");
    const set = await harness.callRpc("setPreference", {
      key,
      value: "machine",
      origin: "window-a",
    });
    const cli = await harness.runCli([
      "prefs",
      "set",
      key,
      "project",
      "--json",
    ]);
    assert.equal(cli.exitCode, 0);
    await assert.rejects(
      harness.callRpc("setPreference", { key, value: "sideways" }),
      /Invalid value for organizationMode/,
    );
    const after = await read();
    assert.equal(after.preferences[key], "project");
    const reset = await harness.callRpc("resetPreference", { key });
    const final = await read();
    assert.deepEqual(final, before);
    const signals = harness.realtimeSignals.filter(
      ({ channel }) => !channel.startsWith("svc."),
    );
    assert.deepEqual(
      signals,
      ["machine", "project", "chronological"].map((value, i) => ({
        channel: "preferences",
        payload: { key, value, origin: i === 0 ? "window-a" : null },
      })),
    );
    const tags = namedTags(harness);
    assert.deepEqual(
      tags,
      Array.from({ length: 4 }, () => ["preferences"]),
    );
    return [
      withoutArchivedPreference(before),
      set,
      cli.stdout,
      withoutArchivedPreference(after),
      reset,
      withoutArchivedPreference(final),
      signals,
      tags,
    ];
  } finally {
    await harness.dispose();
  }
}

export async function notificationLevels({
  createFakePluginHost,
  testFactory,
  pushPlugin,
}) {
  const metadata = new Map();
  const { bb, harness } = createFakePluginHost({
    pluginId: "push-notifications",
    sdk: {
      subscribe: () => () => {},
      threads: {
        experimental_listAncestors: async ({ threadIds }) => ({
          threads: threadIds.map((threadId) => ({
            threadId,
            ancestorIds: threadId === "child" ? ["parent"] : [],
          })),
        }),
        experimental_listDescendants: async () => ({
          threads: [{ threadId: "parent", descendantIds: ["child"] }],
        }),
        updatePluginMetadata: async ({ threadId, set }) => {
          metadata.set(threadId, set);
          return set;
        },
        experimental_listPluginMetadata: async ({ threadIds }) => ({
          threads: threadIds.map((threadId) => ({
            threadId,
            metadata: metadata.get(threadId) ?? {},
          })),
        }),
      },
    },
  });
  try {
    await testFactory(pushPlugin)(bb);
    const published = harness.registrations.experimental_publishedRpcMethods;
    assert.deepEqual(
      published.map((entry) => entry.method),
      ["notifications.send"],
    );
    const read = () =>
      harness.callRpc("threadNotifications.keyed", { keys: ["child"] });
    const before = await read();
    assert.deepEqual(before, { child: { own: "inherit", ancestorCap: null } });
    const written = await harness.callRpc("threadNotifications.set", {
      threadId: "parent",
      level: "muted",
    });
    assert.deepEqual(written, { own: "muted", ancestorCap: null });
    const after = await read();
    assert.deepEqual(after, {
      child: {
        own: "inherit",
        ancestorCap: { level: "muted", threadId: "parent" },
      },
    });
    const tags = namedTags(harness);
    assert.deepEqual(tags, [["thread:parent", "thread:child"]]);
    const devices = await harness.callRpc("pushSubscriptions.list", {});
    assert.deepEqual(devices, { subscriptions: [] });
    return [published, before, written, after, tags, devices];
  } finally {
    await harness.dispose();
  }
}
