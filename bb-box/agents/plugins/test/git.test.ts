import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Resource, RowPart, ThreadState } from "@bb-box/agents-protocol";
import { createTestDeployment } from "@bb-box/agents-server/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { GitFile, GitState } from "../git/contract.ts";
import type { Memory } from "../memory/contract.ts";
import type { CommandEnded } from "../commands/contract.ts";
import { gitPlugin } from "../git/server.ts";
import {
  inspectScript,
  parseInspection,
  repositoryName,
} from "../git/shell.ts";
import { builtinPlugins } from "../index.ts";
import { standInComputerPlugin } from "./stand-in-computer.ts";
import {
  type Bb,
  callTool,
  deployment,
  newThread,
  settled,
} from "./helpers.ts";

const listed = async (bb: Bb, threadId: string): Promise<Resource[]> =>
  (
    await bb.api<{ resources: Resource[] }>(
      "sawyer",
      "GET",
      `/api/v1/resources/${threadId}`,
    )
  ).resources;

/** A repository with one commit on `main`, made the way an agent would: through the shell. */
const makeRepository = async (bb: Bb, threadId: string, name: string) => {
  const made = await callTool(bb, threadId, "bash", {
    command: `git init -q -b main ${name} && cd ${name} && git config user.email t@example.com && git config user.name Test && echo one > a.txt && git add -A && git commit -q -m first && echo made`,
  });
  expect(made.call.output).toContain("made");
};

type Worktree = {
  resourceId: string;
  path: string;
  branch: string;
  base: string;
  created: boolean;
  message: string;
  /** How setup ended, when the call saw it end. */
  setup?: { exitCode: number; output: string };
  /** The background command setup was left running as. */
  setupJob?: string;
};

/** Word that a background command ended, as the thread shows it. */
const endedRows = (state: ThreadState): RowPart[] =>
  state.messages.flatMap((message) =>
    message.parts.flatMap((part) =>
      part.type === "row" && part.kind === "commands.ended" ? [part] : [],
    ),
  );

let said = 0;

/**
 * Wait for word in the thread that a worktree's setup ended, and for the agent to have answered
 * it. Something plain is said first: the echo model answers a turn nobody typed, such as the
 * one a command's end gives it, by going back to the last thing a person said, and that should
 * not be a `/tool` message.
 */
async function reported(
  bb: Bb,
  threadId: string,
  job: string,
): Promise<CommandEnded> {
  const text = `carry on ${++said}`;
  await bb.api("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
    text,
    requestId: `git-say-${said}`,
  });
  const mine = (state: ThreadState) =>
    endedRows(state).find((row) => (row.data as CommandEnded).id === job);
  const after = await bb.follow("sawyer", threadId, (state) => {
    if (!settled(state) || mine(state) === undefined) return false;
    const row = state.messages.findLastIndex((message) =>
      message.parts.some(
        (part) => part.type === "row" && part.kind === "commands.ended",
      ),
    );
    const answered = state.messages
      .slice(row + 1)
      .some((message) => message.role === "assistant");
    const heard = state.messages.some((message) =>
      message.parts.some((part) => part.type === "text" && part.text === text),
    );
    return answered && heard;
  });
  return mine(after)!.data as CommandEnded;
}

/**
 * The exit code of a worktree's setup, once it is over. A setup that ends at once is in the
 * tool's result; one still running then is a background command, and its end is word in the
 * thread. A quick command is the first on a quiet machine and can be the second on a busy one.
 */
async function setupExit(
  bb: Bb,
  threadId: string,
  made: Worktree,
): Promise<number | undefined> {
  if (made.setup !== undefined) return made.setup.exitCode;
  expect(made.setupJob).toBeDefined();
  return (await reported(bb, threadId, made.setupJob!)).exitCode;
}

describe("git on a machine with real programs", () => {
  let bb: Bb;
  // The machine is a directory of its own for this run, outside any repository: nothing is
  // left from the last run, and git finds no checkout around the machine's home.
  const machinesDir = mkdtempSync(join(tmpdir(), "agents-git-"));
  beforeAll(async () => {
    bb = await deployment(
      // Running commands are looked at this often, so word of a setup's end comes soon.
      {
        AGENTS_SANDBOX: "stand-in",
        AGENTS_LOCAL_MACHINES: machinesDir,
        AGENTS_COMMANDS_LOOK_MS: "250",
      },
      [gitPlugin],
    );
  });
  afterAll(async () => {
    await bb.close();
    rmSync(machinesDir, { recursive: true, force: true });
  });

  it("gives a thread a worktree, works in it, and finds it again", async () => {
    const thread = await newThread(bb);
    await makeRepository(bb, thread.id, "repo-a");
    // Making it in the machine's home tracked nothing: the home is not a repository.
    expect(await listed(bb, thread.id)).toEqual([]);

    const first = await callTool(bb, thread.id, "worktree", {
      repository: "repo-a",
    });
    expect(first.call.status).toBe("done");
    const made = JSON.parse(String(first.call.output)) as Worktree;
    expect(made.created).toBe(true);
    expect(made.branch).toMatch(/^bb\//);
    expect(made.base).toBe("main");
    expect(made.path).toContain("/worktrees/repo-a/");
    // Everyone in the thread is shown where the work is happening.
    expect(JSON.stringify(first.state)).toContain(
      "Working in repo-a on machine",
    );

    const [resource, ...others] = await listed(bb, thread.id);
    expect(others).toEqual([]);
    expect(resource).toMatchObject({
      id: made.resourceId,
      kind: "worktree",
      ownership: "owned",
      data: { branch: made.branch, base: "main", path: made.path },
      state: {
        branch: made.branch,
        base: "main",
        ahead: 0,
        changed: 0,
        dirty: false,
      },
    });

    // The thread works there now.
    const here = await callTool(bb, thread.id, "bash", {
      command: "pwd && git branch --show-current",
    });
    expect(here.call.output).toContain(made.path);
    expect(here.call.output).toContain(made.branch);

    const again = await callTool(bb, thread.id, "worktree", {
      repository: "../../../repo-a",
    });
    const found = JSON.parse(String(again.call.output)) as Worktree;
    expect(found).toMatchObject({
      created: false,
      path: made.path,
      resourceId: made.resourceId,
    });
    expect(await listed(bb, thread.id)).toHaveLength(1);

    // Removed with nothing done in it, its branch goes too, and the thread is back at home.
    await bb.api(
      "sawyer",
      "POST",
      `/api/v1/resources/${thread.id}/${made.resourceId}/actions/remove`,
    );
    const home = await callTool(bb, thread.id, "bash", {
      command:
        "git -C repo-a branch --list && git -C repo-a worktree list | wc -l",
    });
    expect(home.call.status).toBe("done");
    expect(home.call.output).not.toContain("bb/");
    expect(home.call.output).toContain("main");
    expect(String(home.call.output).trim().endsWith("1")).toBe(true);
  });

  it("removes the worktree a thread made when a person says to, and leaves what it found", async () => {
    const thread = await newThread(bb);
    await makeRepository(bb, thread.id, "repo-clean");
    const { call } = await callTool(bb, thread.id, "worktree", {
      repository: "repo-clean",
    });
    const made = JSON.parse(String(call.output)) as Worktree;
    const at = `/api/v1/resources/${thread.id}`;
    // What archiving asks about is what the thread made itself.
    const owned = await bb.api<{ resources: Resource[] }>(
      "sawyer",
      "GET",
      `${at}/owned`,
    );
    expect(owned.resources.map((resource) => resource.id)).toEqual([
      made.resourceId,
    ]);
    const done = await bb.api<{ cleaned: string[]; failed: unknown[] }>(
      "sawyer",
      "POST",
      `${at}/cleanup`,
    );
    expect(done).toEqual({ cleaned: ["repo-clean"], failed: [] });
    expect(
      (await listed(bb, thread.id)).map((resource) => resource.kind),
    ).not.toContain("worktree");
    // The worktree is gone from the machine, and the repository it came from is still there.
    const there = await callTool(bb, thread.id, "bash", {
      command: `(test -e ${made.path} && echo still || echo gone) && git -C repo-clean rev-parse --is-inside-work-tree`,
    });
    expect(there.call.output).toContain("gone");
    expect(there.call.output).toContain("true");
  });

  it("keeps a worktree with work in it, and removes the rest when its thread is deleted", async () => {
    const thread = await newThread(bb);
    await makeRepository(bb, thread.id, "repo-gone");
    await makeRepository(bb, thread.id, "repo-kept");
    const clean = JSON.parse(
      String(
        (await callTool(bb, thread.id, "worktree", { repository: "repo-gone" }))
          .call.output,
      ),
    ) as Worktree;
    const dirty = JSON.parse(
      String(
        (
          await callTool(bb, thread.id, "worktree", {
            repository: "~/repo-kept",
          })
        ).call.output,
      ),
    ) as Worktree;
    // Files git ignores are no work: the clean one has some, and goes anyway.
    const touched = await callTool(bb, thread.id, "bash", {
      command: `echo ignored > ${clean.path}/.gitignore && git -C ${clean.path} add .gitignore && git -C ${clean.path} -c user.email=t@example.com -c user.name=Test commit -q -m ignore && mkdir ${clean.path}/ignored && echo x > ${clean.path}/ignored/x && echo new > ${dirty.path}/new.txt && echo ok`,
    });
    expect(touched.call.output).toContain("ok");

    // Asked to remove the one with work in it, it says so and keeps it.
    const at = `/api/v1/resources/${thread.id}`;
    const refused = await bb
      .api("sawyer", "POST", `${at}/${dirty.resourceId}/actions/remove`)
      .then(
        () => "removed",
        (error: unknown) => String(error),
      );
    expect(refused).toContain("uncommitted changes");
    expect(existsSync(dirty.path)).toBe(true);

    await bb.api("sawyer", "DELETE", `/api/v1/threads/${thread.id}`);
    expect(existsSync(clean.path)).toBe(false);
    expect(existsSync(dirty.path)).toBe(true);
    // The clean one had a commit: its branch is kept.
    const repo = join(clean.path, "../../../repo-gone");
    expect(
      execFileSync("git", [
        "-C",
        repo,
        "branch",
        "--list",
        clean.branch,
      ]).toString(),
    ).toContain(clean.branch);
  });

  it("sets up a copy with what memory says of the place, when the call does not say", async () => {
    const thread = await newThread(bb);
    await makeRepository(bb, thread.id, "repo-place");
    const pwd = await callTool(bb, thread.id, "bash", {
      command: "cd repo-place && pwd",
    });
    const path = String(pwd.call.output).trim().split("\n").at(-1)!;
    // Kept for the person: a private thread like this one writes none of the shared memory.
    await bb.api("sawyer", "PUT", "/api/v1/memory/places", {
      scope: "person",
      name: "repo-place",
      machine: "machine",
      path,
      setup: "echo from-memory > .setup-ran",
    });
    const touched = async () =>
      (
        await bb.api<Memory>("sawyer", "GET", "/api/v1/memory?scope=person")
      ).places.find((one) => one.name === "repo-place")?.touchedAt ?? 0;
    const saved = await touched();
    expect(saved).toBeGreaterThan(0);
    await new Promise((done) => setTimeout(done, 5));
    const { call } = await callTool(bb, thread.id, "worktree", {
      repository: "repo-place",
    });
    const made = JSON.parse(String(call.output)) as Worktree;
    expect(await setupExit(bb, thread.id, made)).toBe(0);
    const ran = await callTool(bb, thread.id, "bash", {
      command: "cat .setup-ran",
    });
    expect(ran.call.output).toContain("from-memory");
    // Starting work at the place made it recent, so the prompt keeps showing it.
    expect(await touched()).toBeGreaterThan(saved);
  }, 40_000);

  it("starts a slow setup in the background, returns at once, and the thread hears how it ended", async () => {
    const thread = await newThread(bb);
    await makeRepository(bb, thread.id, "repo-slow");
    // It cannot end before the test lets it, so the call that returns has not waited for it.
    const setup =
      "while [ ! -e ../release ]; do sleep 0.2; done; echo slow > .setup-ran && echo installed";
    const { call } = await callTool(bb, thread.id, "worktree", {
      repository: "repo-slow",
      setup,
    });
    expect(call.status).toBe("done");
    const made = JSON.parse(String(call.output)) as Worktree;
    // The call did not wait: there is no outcome yet, only the command setup runs as.
    expect(made.setup).toBeUndefined();
    expect(made.setupJob).toBe("b1");
    expect(made.message).toContain("running in the background as command b1");
    expect(made.message).toContain("wait for that message");
    const early = await callTool(bb, thread.id, "bash", {
      command: "pwd; test -e .setup-ran && echo there || echo not-yet",
    });
    expect(early.call.output).toContain(made.path);
    expect(early.call.output).toContain("not-yet");
    // It is on the thread's list as a command, and the worktree says setup was started.
    const during = await listed(bb, thread.id);
    expect(during.find((one) => one.kind === "command")).toMatchObject({
      title: setup,
      data: { jobId: "b1" },
    });
    expect(during.find((one) => one.kind === "worktree")?.data).toMatchObject({
      setup,
    });

    // Asked for again while setup runs, the worktree is found and setup is not started twice.
    const again = await callTool(bb, thread.id, "worktree", {
      repository: "../../../repo-slow",
      setup,
    });
    const found = JSON.parse(String(again.call.output)) as Worktree;
    expect(found).toMatchObject({ created: false, path: made.path });
    expect(found.setup).toBeUndefined();
    expect(found.setupJob).toBeUndefined();

    await callTool(bb, thread.id, "bash", { command: "touch ../release" });
    const ended = await reported(bb, thread.id, "b1");
    expect(ended).toMatchObject({
      id: "b1",
      command: setup,
      status: "done",
      exitCode: 0,
    });
    expect(ended.output).toContain("installed");
    const late = await callTool(bb, thread.id, "bash", {
      command: "cat .setup-ran",
    });
    expect(late.call.output).toContain("slow");
    const commandsRun = (await listed(bb, thread.id)).filter(
      (one) => one.kind === "command",
    );
    expect(commandsRun).toHaveLength(1);
  }, 60_000);

  it("tells the thread of a setup that failed in the background, and does not run it again", async () => {
    const thread = await newThread(bb);
    await makeRepository(bb, thread.id, "repo-broken");
    const setup = "sleep 2; echo no-such-package; exit 3";
    const { call } = await callTool(bb, thread.id, "worktree", {
      repository: "repo-broken",
      setup,
    });
    const made = JSON.parse(String(call.output)) as Worktree;
    expect(made.setupJob).toBe("b1");
    const ended = await reported(bb, thread.id, "b1");
    expect(ended).toMatchObject({ status: "failed", exitCode: 3 });
    expect(ended.output).toContain("no-such-package");
    // The worktree is usable all the same, and what was started once is not started again.
    const again = await callTool(bb, thread.id, "worktree", {
      repository: "../../../repo-broken",
      setup,
    });
    const found = JSON.parse(String(again.call.output)) as Worktree;
    expect(found).toMatchObject({ created: false, path: made.path });
    expect(found.setupJob).toBeUndefined();
    // One that failed at once is in the tool's result, and is tried again when asked again.
    const other = await newThread(bb);
    const failing = { repository: "repo-broken", setup: "echo oops; exit 4" };
    const quick = await callTool(bb, other.id, "worktree", failing);
    const broke = JSON.parse(String(quick.call.output)) as Worktree;
    if (broke.setup !== undefined) {
      expect(broke.setup).toMatchObject({ exitCode: 4 });
      expect(broke.message).toContain("failed with exit code 4");
      const retried = await callTool(bb, other.id, "worktree", {
        ...failing,
        repository: "../../../repo-broken",
      });
      expect(JSON.parse(String(retried.call.output))).toMatchObject({
        setup: { exitCode: 4 },
      });
    }
  }, 60_000);

  it("says what changed, shows the diff against the base, and commits", async () => {
    const thread = await newThread(bb);
    await makeRepository(bb, thread.id, "repo-b");
    const { call } = await callTool(bb, thread.id, "worktree", {
      repository: "repo-b",
      branch: "feature/b",
      setup: "echo ready > .setup-ran",
    });
    const made = JSON.parse(String(call.output)) as Worktree;
    expect(made).toMatchObject({ branch: "feature/b" });
    expect(await setupExit(bb, thread.id, made)).toBe(0);

    await callTool(bb, thread.id, "bash", {
      command: "echo two >> a.txt && echo new > b.txt",
    });
    // The round of tools ended, so the list already says so.
    const [changed] = await listed(bb, thread.id);
    expect(changed?.state).toMatchObject({ changed: 3, dirty: true, ahead: 0 });

    const at = `/api/v1/git/${thread.id}/${made.resourceId}`;
    const { patch, truncated } = await bb.api<{
      patch: string;
      truncated: boolean;
    }>("sawyer", "GET", `${at}/diff`);
    expect(truncated).toBe(false);
    expect(patch).toContain("+++ b/a.txt");
    expect(patch).toContain("+two");
    expect(patch).toContain("+++ b/b.txt");
    const only = await bb.api<{ patch: string }>(
      "sawyer",
      "GET",
      `${at}/diff?path=b.txt`,
    );
    expect(only.patch).not.toContain("a.txt");

    const status = await bb.api<{ state: GitState; files: GitFile[] }>(
      "sawyer",
      "GET",
      `${at}/status`,
    );
    expect(status.files).toContainEqual({
      path: "a.txt",
      status: "modified",
      letter: "M",
      added: 1,
      removed: 0,
    });
    expect(status.files).toContainEqual({
      path: "b.txt",
      status: "added",
      letter: "A",
      added: 1,
      removed: 0,
    });

    const committed = await callTool(bb, thread.id, "commit", {
      resourceId: made.resourceId,
      message: "it's a change",
    });
    expect(committed.call.status).toBe("done");
    expect(JSON.parse(String(committed.call.output))).toMatchObject({
      committed: true,
    });
    // The commit is by the person the thread is answering. The repository's own identity
    // (set when it was made) is who committed it.
    const by = await callTool(bb, thread.id, "bash", {
      command: "git log -1 --format='%an <%ae> / %cn <%ce>'",
    });
    expect(by.call.output).toContain(
      "Sawyer <sawyer@example.com> / Test <t@example.com>",
    );
    const after = await bb.api<{ state: GitState }>(
      "sawyer",
      "GET",
      `${at}/status`,
    );
    // Committed work is still what the thread changed against its base.
    expect(after.state).toMatchObject({ dirty: false, ahead: 1, changed: 3 });
    const none = await bb.api<{ committed: boolean }>(
      "sawyer",
      "POST",
      `${at}/commit`,
      {
        message: "again",
      },
    );
    expect(none.committed).toBe(false);

    // A person removes the worktree. Its branch has a commit, so the branch stays.
    const removed = await bb.api<{ message: string }>(
      "sawyer",
      "POST",
      `/api/v1/resources/${thread.id}/${made.resourceId}/actions/remove`,
    );
    expect(removed.message).toContain("was kept");
    expect(await listed(bb, thread.id)).toEqual([]);
    const left = await callTool(bb, thread.id, "bash", {
      command: `ls -d ${made.path} 2>/dev/null || echo gone; git -C repo-b branch --list feature/b`,
    });
    expect(left.call.output).toContain("gone");
    expect(left.call.output).toContain("feature/b");
  }, 40_000);

  it("clones a repository given by address, and starts from what its remote has", async () => {
    const thread = await newThread(bb);
    await makeRepository(bb, thread.id, "repo-d");
    const home = String(
      (await callTool(bb, thread.id, "bash", { command: "pwd" })).call.output,
    );
    const address = `file://${home.trim().split("\n").at(-1)}/repo-d`;
    const { call } = await callTool(bb, thread.id, "worktree", {
      repository: address,
    });
    expect(call.status).toBe("done");
    const made = JSON.parse(String(call.output)) as Worktree & {
      repository: string;
    };
    expect(made.repository.endsWith("/repos/repo-d")).toBe(true);
    expect(made).toMatchObject({ created: true, base: "origin/main" });
    const [resource] = await listed(bb, thread.id);
    expect(resource).toMatchObject({
      kind: "worktree",
      state: { ahead: 0, behind: 0, changed: 0 },
    });
    // Its name is its repository's, not that of the directory the worktree is in.
    expect(made.path.endsWith("/repo-d")).toBe(false);
    expect((resource!.state as unknown as GitState).repository).toBe("repo-d");
  });

  it("tracks a repository a tool changed without being told", async () => {
    const thread = await newThread(bb);
    await makeRepository(bb, thread.id, "repo-c");
    const wrote = await callTool(bb, thread.id, "write", {
      path: "repo-c/a.txt",
      content: "changed\n",
    });
    expect(wrote.call.status).toBe("done");
    const [resource, ...others] = await listed(bb, thread.id);
    expect(others).toEqual([]);
    expect(resource).toMatchObject({
      kind: "repository",
      ownership: "referenced",
      title: "repo-c",
      // Nothing it was cloned from: it is named after the directory it is in.
      state: { repository: "repo-c", branch: "main", changed: 1, dirty: true },
    });
    // What somebody already had has nothing to remove.
    const response = await bb.request(
      "sawyer",
      "POST",
      `/api/v1/resources/${thread.id}/${resource!.id}/actions/remove`,
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
  });
});

describe("what a list is told of where a thread works", () => {
  let bb: Bb;
  const machinesDir = mkdtempSync(join(tmpdir(), "agents-git-facts-"));
  beforeAll(async () => {
    bb = await deployment(
      { AGENTS_SANDBOX: "stand-in", AGENTS_LOCAL_MACHINES: machinesDir },
      [gitPlugin],
    );
  });
  afterAll(async () => {
    await bb.close();
    rmSync(machinesDir, { recursive: true, force: true });
  });
  type Summary = {
    id: string;
    facts?: {
      workplace?: { branch: string | null; repository?: string | null };
    };
  };
  const workplace = async (threadId: string) =>
    (
      await bb.api<{ threads: Summary[] }>("sawyer", "GET", "/api/v1/threads")
    ).threads.find((one) => one.id === threadId)?.facts?.workplace;

  it("is its repository by name, and is told as soon as it changes, with nothing running and nobody watching", async () => {
    const thread = await newThread(bb);
    await makeRepository(bb, thread.id, "repo-f");
    await callTool(bb, thread.id, "write", {
      path: "repo-f/a.txt",
      content: "changed\n",
    });
    await expect
      .poll(() => workplace(thread.id))
      .toMatchObject({ branch: "main", repository: "repo-f" });

    // The repository is given somewhere it was cloned from and another branch, on the machine
    // and not by the thread; and the thread's list of resources is looked at again, which
    // runs nothing in the thread. Nobody has the thread open.
    const [resource] = await listed(bb, thread.id);
    const path = (resource!.data as { path: string }).path;
    execFileSync(
      "git",
      ["remote", "add", "origin", "https://example.com/owner/named.git"],
      {
        cwd: path,
      },
    );
    execFileSync("git", ["checkout", "-q", "-b", "another"], { cwd: path });
    await bb.api("sawyer", "POST", `/api/v1/resources/${thread.id}/refresh`);
    const [looked] = await listed(bb, thread.id);
    expect(looked!.state).toMatchObject({
      branch: "another",
      repository: "named",
    });
    // The list hears of it without a run and without the thread being opened by anyone.
    await expect
      .poll(() => workplace(thread.id), { timeout: 10_000 })
      .toMatchObject({ branch: "another", repository: "named" });

    // Unloaded, and loaded again by a read: it says the same.
    await bb.evict();
    await bb.api("sawyer", "GET", `/api/v1/threads/${thread.id}/state`);
    expect(await workplace(thread.id)).toMatchObject({
      branch: "another",
      repository: "named",
    });
  }, 60_000);
});

describe("git where background commands are switched off", () => {
  let bb: Bb;
  const machinesDir = mkdtempSync(join(tmpdir(), "agents-git-plain-"));
  beforeAll(async () => {
    bb = await createTestDeployment({
      plugins: [
        ...builtinPlugins.filter((plugin) => plugin.manifest.id !== "commands"),
        standInComputerPlugin,
      ],
      env: { AGENTS_SANDBOX: "stand-in", AGENTS_LOCAL_MACHINES: machinesDir },
    });
    await bb.person("sawyer");
  });
  afterAll(async () => {
    await bb.close();
    rmSync(machinesDir, { recursive: true, force: true });
  });

  it("waits for setup, as there is nothing to leave it running with", async () => {
    const thread = await newThread(bb);
    await makeRepository(bb, thread.id, "repo-plain");
    const { call } = await callTool(bb, thread.id, "worktree", {
      repository: "repo-plain",
      // Longer than a background command is watched for at its start.
      setup: "sleep 2 && echo ready > .setup-ran",
    });
    expect(call.status).toBe("done");
    const made = JSON.parse(String(call.output)) as Worktree;
    expect(made.setup).toMatchObject({ exitCode: 0 });
    expect(made.setupJob).toBeUndefined();
    const ran = await callTool(bb, thread.id, "bash", {
      command: "cat .setup-ran",
    });
    expect(ran.call.output).toContain("ready");
  }, 40_000);
});

describe("a repository's name", () => {
  const dir = mkdtempSync(join(tmpdir(), "agents-git-name-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const sh = (cwd: string, command: string) =>
    execFileSync("/bin/sh", ["-c", command], { cwd, encoding: "utf8" });
  /** What the git plugin reads of a directory, with the script it runs on a machine. */
  const inspect = (cwd: string) => {
    const output = sh(cwd, inspectScript(undefined, false));
    return { output, state: parseInspection(output).state };
  };
  const init = (name: string) => {
    sh(
      dir,
      `git init -q -b main ${name} && cd ${name} && git config user.email t@example.com && git config user.name Test && echo one > a.txt && git add -A && git commit -q -m first`,
    );
    return join(dir, name);
  };

  it("is the directory it is in, for a repository cloned from nowhere", () => {
    expect(inspect(init("alone")).state.repository).toBe("alone");
  });

  it("is the last part of where it was cloned from, however the directory is called", () => {
    const repo = init("some-folder");
    for (const [address, name] of [
      ["https://github.com/owner/named.git", "named"],
      ["https://github.com/owner/named", "named"],
      ["https://github.com/owner/named/", "named"],
      ["git@github.com:owner/named.git", "named"],
      ["git@example.com:named.git", "named"],
      ["ssh://git@example.com:2222/group/sub/named.git", "named"],
      ["/srv/git/named.git", "named"],
      ["../named", "named"],
    ] as const) {
      sh(
        repo,
        `git remote remove origin 2>/dev/null; git remote add origin '${address}'`,
      );
      expect(inspect(repo).state.repository, address).toBe(name);
    }
  });

  it("is `owner/name` too where the address names a host, and no more than that", () => {
    const repo = init("with-owner");
    for (const [address, remote] of [
      ["https://github.com/owner/named.git", "owner/named"],
      ["https://github.com/owner/named/", "owner/named"],
      ["git@github.com:owner/named.git", "owner/named"],
      ["ssh://git@example.com:2222/group/sub/named.git", "sub/named"],
      ["https://someone:s3cr3t@example.com/owner/named.git", "owner/named"],
      // Nothing that is not an owner and a name: a host with one part, a path, a folder beside it.
      ["git@example.com:named.git", null],
      ["https://example.com/named", null],
      ["/srv/git/named.git", null],
      ["../named", null],
    ] as const) {
      sh(
        repo,
        `git remote remove origin 2>/dev/null; git remote add origin '${address}'`,
      );
      const { output, state } = inspect(repo);
      expect(state.remote, address).toBe(remote);
      expect(output, address).not.toContain("s3cr3t");
    }
    expect(inspect(init("no-remote")).state.remote).toBeNull();
  });

  it("prints nothing of a remote's address but the name, so a token in one stays on the machine", () => {
    const repo = init("with-token");
    sh(
      repo,
      "git remote add origin 'https://someone:s3cr3t-t0ken@example.com/owner/named.git'",
    );
    const { output, state } = inspect(repo);
    expect(state.repository).toBe("named");
    expect(output).not.toContain("s3cr3t");
    expect(output).not.toContain("someone");
    expect(output).not.toContain("example.com");
  });

  it("is the first remote's when there is no origin", () => {
    const repo = init("no-origin");
    sh(repo, "git remote add upstream https://example.com/owner/theirs.git");
    expect(inspect(repo).state.repository).toBe("theirs");
  });

  it("is its clone's for a worktree, whose own directory is named after a branch", () => {
    const repo = init("main-checkout");
    sh(
      repo,
      `git worktree add -q -b fix-a-thing ${join(dir, "trees", "fix-a-thing")}`,
    );
    const tree = inspect(join(dir, "trees", "fix-a-thing")).state;
    expect(tree).toMatchObject({
      repository: "main-checkout",
      branch: "fix-a-thing",
    });
    // ...and the remote's once the clone has one: a worktree shares its clone's remotes.
    sh(repo, "git remote add origin https://example.com/owner/project.git");
    expect(inspect(join(dir, "trees", "fix-a-thing")).state.repository).toBe(
      "project",
    );
    // From a directory inside it, too.
    sh(repo, "mkdir -p deep/er");
    expect(inspect(join(repo, "deep", "er")).state.repository).toBe("project");
  });

  it("is read from git's own directory where there is no checkout to name it", () => {
    expect(repositoryName(null, "/home/u/projects/thing/.git")).toBe("thing");
    expect(repositoryName(null, "/srv/git/thing.git")).toBe("thing");
    expect(repositoryName(null, "/home/u/thing/.bare")).toBe("thing");
    expect(repositoryName(null, "/home/u/thing/.git/modules/part")).toBe(
      "part",
    );
    expect(repositoryName("", "/home/u/thing/.git")).toBe("thing");
    expect(repositoryName("  named\u0007 ", "/home/u/thing/.git")).toBe(
      "named",
    );
    expect(repositoryName(null, "/.git")).toBeNull();
    expect(repositoryName(null, "relative/.git")).toBeNull();
    expect(repositoryName(null, null)).toBeNull();
  });

  it("is nothing for a directory that is not a repository", () => {
    sh(dir, "mkdir -p plain");
    expect(inspect(join(dir, "plain")).state).toMatchObject({
      missing: true,
      repository: null,
    });
  });
});
