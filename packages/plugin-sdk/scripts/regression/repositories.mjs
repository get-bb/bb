import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const memberName = (wire) => wire.slice(wire.lastIndexOf(".") + 1);

function memberContract({ contract }) {
  return Object.fromEntries(
    Object.entries(contract).map(([wire, member]) => [
      memberName(wire),
      { ...member, wire },
    ]),
  );
}

function memberWorker(entry, worker) {
  const contract = memberContract(entry);
  return {
    contract,
    call: (name, ...args) =>
      worker.experimental_call(contract[name].wire, ...args),
    dispose: () => worker.experimental_dispose(),
  };
}

// These take only an environment ID now, and ignore other fields instead of
// refusing them.
const ID_ONLY = [
  "fetchRemoteBranches",
  "markDraft",
  "markReady",
  "refresh",
  "repos",
];

const publicMethods = (harness) =>
  harness.registrations.experimental_publishedRpcMethods
    .filter(({ method }) => !method.startsWith("svc."))
    .map((entry) => {
      if (!ID_ONLY.includes(entry.method)) return entry;
      const { additionalProperties: _, ...inputSchema } = entry.inputSchema;
      return { ...entry, inputSchema };
    })
    .sort((a, b) => (a.method < b.method ? -1 : 1));

const publicTags = (tags) => tags?.filter((tag) => !tag.startsWith("svc."));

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
  const worker = memberWorker(gitHost, createWorker(gitHost, options));
  const pr = memberWorker(prHost, createWorker(prHost, options));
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
      worker.call("status", input, {
        signal: AbortSignal.abort(),
      }),
      { name: "AbortError" },
    );
    const clean = await worker.call("status", input);
    assert.equal(clean.outcome, "available");
    assert.equal(clean.value.workingTree.fileCount, 0);
    await writeFile(file, "two\n");
    const request = {
      path,
      freshness: { work: "two", refs: "main" },
      files: [query],
    };
    const snapshot = await worker.call("snapshot", request);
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
    const repeat = await worker.call("snapshot", {
      ...request,
      statusUnless: status.fingerprint,
      files: [{ ...query, unless: listed.fingerprint }],
    });
    assert.deepEqual(repeat.value, {
      status: { outcome: "unchanged" },
      files: [{ outcome: "unchanged" }],
    });
    const refs = await pr.call("upstream", { path });
    assert.deepEqual(refs, { branchName: "main", oid: null });
    git("checkout", "--detach");
    const read = { path, refresh: false, known: null };
    const views = await pr.call("views", {
      reads: [read, { ...read, path: join(tempDir, "missing") }],
    });
    const outcomes = views.map((row) => row.lookup.outcome);
    assert.deepEqual(outcomes, ["none", "unavailable"]);
    assert.equal(views[0].refs.branchName, null);
    assert.equal(views[1].refs, null);
    assert.equal(pr.contract.views.experimental_retryable, true);
    assert.notEqual(pr.contract.act.experimental_retryable, true);
    await worker.dispose();
    await assert.rejects(worker.call("status", input), /disposed/);
    return [
      Object.keys(worker.contract).sort(),
      Object.keys(pr.contract).sort(),
      clean.value.workingTree.fileCount,
      status.value.workingTree.fileCount,
      names,
      patch,
      repeat.value,
      refs,
      outcomes,
    ];
  } finally {
    await Promise.all([worker.dispose(), pr.dispose()]);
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
    experimental_callHostRpc: ({ method: wire, input, hostId, timeoutMs }) => {
      const method = memberName(wire);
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
    const methods = publicMethods(current);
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

export async function gitWorkingTree({
  createFakePluginHost,
  gitServer,
  makeWorkspaceStatus,
  gitPatchKey,
  testFactory,
}) {
  const env = { environmentId: "work" };
  const target = { type: "uncommitted" };
  const input = { ...env, target };
  const patch = gitPatchKey({
    ...input,
    ignoreWhitespace: false,
    path: "file.ts",
    revision: "r1",
  });
  const updates = [];
  const calls = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: "bb--git",
    sdk: {
      subscribe: () => () => {},
      environments: {
        get: async ({ environmentId: id }) => ({
          id,
          hostId: "machine",
          isGitRepo: id !== "plain",
          path: "/workspace/" + id,
          status: id === "starting" ? "provisioning" : "ready",
          baseBranch: null,
          defaultBranch: "main",
          mergeBaseBranch: "release",
        }),
        update: async (args) => {
          updates.push(args);
        },
        experimental_repos: async () => ({
          repos: [
            {
              rootPath: "/workspace/work",
              path: "/workspace/work",
              label: "",
              source: "main",
            },
          ],
          truncated: false,
        }),
      },
    },
    experimental_callHostRpc: ({ method: wire, input, hostId }) => {
      const method = memberName(wire);
      assert.equal(hostId, "machine");
      assert.equal(input.path, "/workspace/work");
      calls.push(method);
      switch (method) {
        case "status":
          return { outcome: "available", value: makeWorkspaceStatus() };
        case "patches":
          return {
            outcome: "available",
            value: {
              patches: input.paths.map((path) => ({
                path,
                patch: "text",
                truncated: false,
              })),
              deferred: [],
            },
          };
        case "branches":
          return {
            branches: ["main"],
            branchesTruncated: false,
            remoteBranches: [],
            remoteBranchesTruncated: false,
            selectedBranch: null,
          };
        default:
          throw new Error("Unexpected method " + method);
      }
    },
  });
  const mount = testFactory(gitServer);
  let current = harness;
  const call = (method, input) => current.callRpc(method, input);
  try {
    await mount(bb);
    const methods = publicMethods(current);
    assert.equal(new Set(methods.map((entry) => entry.method)).size, 15);
    const keys = ["work", "plain", "starting"];
    const status = await call("status", { keys });
    assert.equal(status.work.outcome, "available");
    assert.equal(status.plain.outcome, "not_applicable");
    assert.equal(status.starting.outcome, "failed");
    assert.deepEqual(await call("status", { keys }), status);
    assert.deepEqual(calls, ["status"]);
    const fresh = await call("workspaceStatus", env);
    assert.deepEqual(fresh, status.work);
    assert.deepEqual(calls, ["status", "status"]);
    const watches = [
      current.experimental_watchRpc("viewed", { input }),
      current.experimental_watchRpc("branches", { input: env }),
      current.experimental_watchRpc("patches", { key: patch }),
    ];
    const branches = await call("branches", env);
    assert.deepEqual(branches.branches, ["main"]);
    const patches = await call("patches", { keys: [patch] });
    assert.equal(patches[patch].patch.path, "file.ts");
    const frames = current.experimental_rpcInvalidations.map(publicTags);
    assert.deepEqual(frames, []);
    for (const stop of watches) stop();
    const refreshed = await call("refresh", env);
    assert.deepEqual(refreshed, { ok: true });
    const change = publicTags(current.experimental_rpcInvalidations.at(-1));
    assert.deepEqual(change, ["status:work", "files:work", "refs:work"]);
    await assert.rejects(
      call("markViewed", { ...input, path: "", revision: "r1" }),
      { code: "invalid_input" },
    );
    assert.deepEqual(await call("viewed", input), { files: [] });
    const mark = await call("markViewed", {
      ...input,
      path: "file.ts",
      revision: "r1",
    });
    assert.deepEqual(mark, { ok: true });
    const saved = await call("viewed", input);
    assert.deepEqual(saved, { files: [{ path: "file.ts", revision: "r1" }] });
    current = (await current.reload(mount)).harness;
    assert.deepEqual(await call("viewed", input), saved);
    const list = await current.runCli([
      "viewed",
      "list",
      "work",
      "--target",
      "uncommitted",
    ]);
    assert.equal(list.exitCode, 0);
    assert.equal(list.stdout, "r1\tfile.ts\n");
    const cleared = await call("clearViewed", input);
    assert.deepEqual(await call("viewed", input), { files: [] });
    const pending = await call("setMergeBase", {
      environmentId: "starting",
      mergeBaseBranch: "main",
    });
    assert.deepEqual(pending, { ok: false, environmentStatus: "provisioning" });
    assert.deepEqual(
      await call("setMergeBase", { ...env, mergeBaseBranch: "main" }),
      { ok: true },
    );
    assert.deepEqual(updates, [{ ...env, mergeBaseBranch: null }]);
    assert.deepEqual(calls, [
      "status",
      "status",
      "branches",
      "patches",
      "status",
    ]);
    return [
      methods,
      status,
      fresh,
      branches,
      patches,
      frames,
      refreshed,
      change,
      mark,
      saved,
      list.stdout,
      cleared,
      pending,
      updates,
      calls,
    ];
  } finally {
    await current.dispose();
  }
}
