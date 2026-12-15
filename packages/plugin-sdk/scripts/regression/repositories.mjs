import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

export async function repositoryWorkers({ gitHost, prHost, createWorker }) {
  const tempDir = await mkdtemp(join(tmpdir(), "bb-replay-repos-"));
  const path = join(tempDir, "checkout");
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.com",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.hooksPath=" + join(tempDir, "no-hooks"),
        ...args,
      ],
      { cwd: path, stdio: "pipe" },
    );
  const options = { experimental_paths: { tempDir, dataDir: tempDir } };
  const worker = createWorker(gitHost, options);
  const pr = createWorker(prHost, options);
  try {
    await mkdir(path);
    git("init", "--initial-branch=main");
    const file = join(path, "example.txt");
    await writeFile(file, "one\n");
    git("add", "example.txt");
    git("commit", "-m", "base");
    const input = { path, freshness: { work: "one", refs: "main" } };
    const query = {
      target: { type: "uncommitted" },
      ignoreWhitespace: false,
      knownPatches: [],
    };
    await assert.rejects(
      worker.experimental_call("status", input, {
        signal: AbortSignal.abort(),
      }),
      { name: "AbortError" },
    );
    const clean = await worker.experimental_call("status", input);
    assert.equal(clean.outcome, "available");
    assert.equal(clean.value.workingTree.fileCount, 0);
    await writeFile(file, "two\n");
    const request = {
      path,
      freshness: { work: "two", refs: "main" },
      files: [query],
    };
    const snapshot = await worker.experimental_call("snapshot", request);
    assert.equal(snapshot.outcome, "available");
    const {
      status,
      files: [listed],
    } = snapshot.value;
    assert.equal(status.value.workingTree.fileCount, 1);
    const names = listed.value.files.map((row) => row.path);
    assert.deepEqual(names, ["example.txt"]);
    const patch = listed.value.initialPatches[0].patch;
    assert.match(patch, /\+two/);
    const repeat = await worker.experimental_call("snapshot", {
      ...request,
      statusUnless: status.fingerprint,
      files: [{ ...query, unless: listed.fingerprint }],
    });
    assert.deepEqual(repeat.value, {
      status: { outcome: "unchanged" },
      files: [{ outcome: "unchanged" }],
    });
    const refs = await pr.experimental_call("upstream", { path });
    assert.deepEqual(refs, { branchName: "main", oid: null });
    git("checkout", "--detach");
    const read = { path, refresh: false, known: null };
    const views = await pr.experimental_call("views", {
      reads: [read, { ...read, path: join(tempDir, "missing") }],
    });
    const outcomes = views.map((row) => row.lookup.outcome);
    assert.deepEqual(outcomes, ["none", "unavailable"]);
    assert.equal(views[0].refs.branchName, null);
    assert.equal(views[1].refs, null);
    assert.equal(prHost.contract.views.experimental_retryable, true);
    assert.notEqual(prHost.contract.act.experimental_retryable, true);
    await worker.experimental_dispose();
    await assert.rejects(worker.experimental_call("status", input), /disposed/);
    return [
      Object.keys(gitHost.contract),
      Object.keys(prHost.contract),
      clean.value.workingTree.fileCount,
      status.value.workingTree.fileCount,
      names,
      patch,
      repeat.value,
      refs,
      outcomes,
    ];
  } finally {
    await Promise.all([
      worker.experimental_dispose(),
      pr.experimental_dispose(),
    ]);
    await rm(tempDir, { recursive: true, force: true });
  }
}

export async function pullRequestStatus({
  createFakePluginHost,
  makeHostResponse,
  prServer,
  testFactory,
}) {
  const env = { environmentId: "one" };
  let isDraft = false;
  let online = true;
  const actions = [];
  const listing = {
    number: 7,
    title: "Fixture",
    state: "OPEN",
    url: "https://github.com/example/project/pull/7",
    autoMerge: false,
    inMergeQueue: false,
    baseRefName: "main",
    headRefName: "feature",
    headRefOid: null,
    updatedAt: "2026-10-01T00:00:00Z",
    checks: [],
    reviewDecision: null,
    reviewRequestCount: 0,
    mergeStateStatus: "CLEAN",
    mergeable: "MERGEABLE",
  };
  const batches = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "bb--github-pr-status",
    sdk: {
      environments: {
        get: async ({ environmentId: id }) => ({
          id,
          isGitRepo: true,
          status: "ready",
          path: "/fixture/" + id,
          hostId: "machine",
        }),
      },
      hosts: {
        get: async () =>
          makeHostResponse({
            id: "machine",
            name: "Fixture",
            status: online ? "connected" : "disconnected",
          }),
      },
    },
    experimental_callHostRpc: ({ method, input, hostId, timeoutMs }) => {
      assert.equal(hostId, "machine");
      if (method === "views") {
        batches.push(input.reads.map((read) => read.path));
        return input.reads.map(({ path }) => ({
          lookup:
            path === "/fixture/one"
              ? { outcome: "found", pullRequest: { ...listing, isDraft } }
              : { outcome: "none" },
          refs: { oid: null, branchName: "feature" },
        }));
      }
      assert.equal(method, "act");
      assert.equal(timeoutMs, 90000);
      assert.equal(input.url, listing.url);
      assert.equal(input.path, "/fixture/one");
      actions.push(input.action);
      if (input.action.method === "merge")
        return { ok: false, message: "fixture refused" };
      isDraft = input.action.operation === "draft";
      return { ok: true };
    },
  });
  let current = harness;
  const mount = testFactory(prServer);
  const call = (method, input = env) => current.callRpc(method, input);
  try {
    await mount(bb);
    const methods = current.registrations.experimental_publishedRpcMethods;
    assert.deepEqual(methods.map((m) => m.method).sort(), [
      "markDraft",
      "markReady",
      "merge",
      "pullRequests",
      "refresh",
    ]);
    const rows = await call("pullRequests", { keys: ["one", "two"] });
    assert.equal(rows.one.pullRequest.state, "open");
    assert.deepEqual(rows.two, { outcome: "absent" });
    assert.deepEqual(batches, [["/fixture/one", "/fixture/two"]]);
    await assert.rejects(call("markReady"), /not a draft/);
    await assert.rejects(call("merge", { ...env, method: "invalid" }), {
      code: "invalid_input",
    });
    assert.equal(actions.length, 0);
    const draft = await call("markDraft");
    assert.equal(draft.message, "Pull request converted to draft");
    const refreshed = await call("refresh");
    assert.deepEqual(refreshed, { ok: true });
    const saved = await call("pullRequests", { keys: ["one"] });
    assert.equal(saved.one.pullRequest.state, "draft");
    current = (await current.reload(mount)).harness;
    assert.deepEqual(await call("pullRequests", { keys: ["one"] }), saved);
    const ready = await current.runCli(["ready", "one"]);
    assert.equal(ready.exitCode, 0);
    await assert.rejects(call("merge", { ...env, method: "merge" }), {
      code: "conflict",
      message: "fixture refused",
    });
    const merged = await call("merge", { ...env, method: "squash" });
    assert.equal(merged.message, "Pull request merge started");
    online = false;
    await assert.rejects(call("markDraft"), /isn't available/);
    assert.deepEqual(actions, [
      { operation: "draft" },
      { operation: "ready" },
      { operation: "merge", method: "merge" },
      { operation: "merge", method: "squash" },
    ]);
    return [
      methods,
      rows,
      batches[0],
      draft,
      refreshed,
      saved,
      ready.stdout,
      merged,
      actions,
    ];
  } finally {
    await current.dispose();
  }
}
