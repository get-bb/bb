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
