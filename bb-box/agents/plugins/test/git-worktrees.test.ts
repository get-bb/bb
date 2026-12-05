import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { definePlugin } from "@bb-box/agents-plugin";
import type { Resource } from "@bb-box/agents-protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  git,
  type ListedWorktree,
  type WorktreeOutcome,
  type WorktreeReport,
} from "../git/contract.ts";
import { gitPlugin } from "../git/server.ts";
import { type Bb, callTool, deployment, newThread } from "./helpers.ts";

// The server's own list of worktrees: apart from git.test.ts, so that the two run at once.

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

describe("the server's worktrees", () => {
  let bb: Bb;
  const machinesDir = mkdtempSync(join(tmpdir(), "agents-worktrees-"));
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

  type Listed = {
    worktrees: (ListedWorktree & { kept?: boolean })[];
    lastRun: WorktreeReport | null;
  };

  it("keeps a deleted thread's worktree in view through another thread of whoever made it, and sweeps it by the rules once it is clean", async () => {
    const thread = await newThread(bb);
    await makeRepository(bb, thread.id, "repo-swept");
    const made = JSON.parse(
      String(
        (
          await callTool(bb, thread.id, "worktree", {
            repository: "repo-swept",
          })
        ).call.output,
      ),
    ) as { resourceId: string; path: string; branch: string };
    const list = () => bb.api<Listed>("sawyer", "GET", "/api/v1/worktrees");

    const first = (await list()).worktrees.find(
      (one) => one.path === made.path,
    );
    expect(first).toMatchObject({
      threadId: thread.id,
      branch: made.branch,
      dirty: 0,
    });
    expect(first?.thread?.title).toBeTypeOf("string");

    // Work left in it: deleting the thread keeps it, and the index still knows it. It is looked
    // at and removed through another thread of the same person's, as them.
    await newThread(bb);
    writeFileSync(join(made.path, "draft.txt"), "draft");
    await bb.api("sawyer", "DELETE", `/api/v1/threads/${thread.id}`);
    const after = (await list()).worktrees.find(
      (one) => one.path === made.path,
    );
    expect(after).toMatchObject({
      threadId: thread.id,
      thread: null,
      dirty: 1,
    });
    expect(after?.threadGoneAt).toBeTypeOf("number");

    // The rules are off: cleaning up now does nothing.
    const idle = await bb.api<WorktreeReport>(
      "sawyer",
      "POST",
      "/api/v1/worktrees/sweep",
      {},
    );
    expect(idle.results).toEqual([]);

    await bb.api("sawyer", "PUT", "/api/v1/worktrees/rules", {
      rules: {
        threadDeleted: true,
        archivedDays: null,
        prMerged: false,
        idleDays: null,
        keepAtMost: null,
      },
    });
    const kept = await bb.api<WorktreeReport>(
      "sawyer",
      "POST",
      "/api/v1/worktrees/sweep",
      {},
    );
    expect(kept.results).toMatchObject([
      { path: made.path, outcome: "kept", reason: "uncommitted changes" },
    ]);
    expect(existsSync(made.path)).toBe(true);

    rmSync(join(made.path, "draft.txt"));
    // Something else in the repository's folder of worktrees: the folder stays.
    writeFileSync(join(dirname(made.path), "notes.txt"), "mine");
    const swept = await bb.api<WorktreeReport>(
      "sawyer",
      "POST",
      "/api/v1/worktrees/sweep",
      {},
    );
    expect(swept.results).toMatchObject([
      { path: made.path, outcome: "removed", reason: "thread deleted" },
    ]);
    expect(existsSync(made.path)).toBe(false);
    expect(existsSync(join(dirname(made.path), "notes.txt"))).toBe(true);
    const last = await list();
    expect(last.worktrees.some((one) => one.path === made.path)).toBe(false);
    expect(last.lastRun?.results).toHaveLength(1);
  });

  it("removes what a person picks, and only what the index knows", async () => {
    const thread = await newThread(bb);
    await makeRepository(bb, thread.id, "repo-picked");
    const made = JSON.parse(
      String(
        (
          await callTool(bb, thread.id, "worktree", {
            repository: "repo-picked",
          })
        ).call.output,
      ),
    ) as { resourceId: string; path: string; branch: string };
    const all = await bb.api<Listed>("sawyer", "GET", "/api/v1/worktrees");
    const mine = all.worktrees.find((one) => one.path === made.path)!;
    const { results } = await bb.api<{ results: WorktreeOutcome[] }>(
      "sawyer",
      "POST",
      "/api/v1/worktrees/remove",
      {
        worktrees: [
          { machineId: mine.machineId, path: made.path },
          { machineId: mine.machineId, path: "/etc" },
        ],
      },
    );
    expect(results).toMatchObject([
      { path: "/etc", outcome: "failed", reason: "not a known worktree" },
      { path: made.path, outcome: "removed" },
    ]);
    expect(existsSync(made.path)).toBe(false);
    // It was the repository's last: its folder in ~/worktrees, empty now, goes with it.
    expect(dirname(made.path)).toMatch(/\/worktrees\/repo-picked$/);
    expect(existsSync(dirname(made.path))).toBe(false);
    expect(existsSync(dirname(dirname(made.path)))).toBe(true);
    // Its thread's list no longer has it.
    expect(
      (await listed(bb, thread.id)).some((one) => one.kind === "worktree"),
    ).toBe(false);
  });
});

/** Says when an ask to clean up now has been handed to the git plugin, which then has it. */
let handedOn = () => {};
const askWatcher = definePlugin({
  manifest: {
    id: "sweep-ask-test",
    name: "Sweep ask",
    description: "Watches cleanups, for tests.",
  },
  server(bb) {
    bb.on(git.sweepWorktrees, (input, next) => {
      const answer = next(input);
      handedOn();
      return answer;
    });
  },
});

describe("cleaning up now while the hourly sweep runs", () => {
  let bb: Bb;
  const machinesDir = mkdtempSync(join(tmpdir(), "agents-worktrees-"));
  const gate = mkdtempSync(join(tmpdir(), "agents-sweep-gate-"));
  beforeAll(async () => {
    bb = await deployment(
      { AGENTS_SANDBOX: "stand-in", AGENTS_LOCAL_MACHINES: machinesDir },
      [gitPlugin, askWatcher],
    );
  });
  afterAll(async () => {
    await bb.close();
    rmSync(machinesDir, { recursive: true, force: true });
    rmSync(gate, { recursive: true, force: true });
  });

  const worktreeOf = async (threadId: string, repository: string) =>
    (
      JSON.parse(
        String(
          (await callTool(bb, threadId, "worktree", { repository })).call
            .output,
        ),
      ) as {
        path: string;
      }
    ).path;

  it("is answered by a sweep of its own that sees what was just changed, not by the one already running", async () => {
    const stays = await newThread(bb);
    await makeRepository(bb, stays.id, "repo-held");
    const stayingPath = await worktreeOf(stays.id, "repo-held");
    const archived = await newThread(bb);
    const archivedPath = await worktreeOf(archived.id, "repo-held");

    // The hourly sweep is held where it looks at the worktrees on the computer: git status there
    // asks this hook, which waits until the test opens the gate.
    const hook = join(gate, "hook.sh");
    writeFileSync(
      hook,
      `#!/bin/sh\ntouch ${gate}/reached\nwhile [ ! -e ${gate}/open ]; do sleep 0.05; done\nexit 1\n`,
      { mode: 0o755 },
    );
    execFileSync("git", ["-C", stayingPath, "config", "core.fsmonitor", hook]);

    // The first rules: nothing has been swept yet, so the sweep starts at once, and is held.
    await bb.api("sawyer", "PUT", "/api/v1/worktrees/rules", {
      rules: {
        threadDeleted: false,
        archivedDays: 0,
        prMerged: false,
        idleDays: 365,
        keepAtMost: null,
      },
    });
    for (
      const deadline = Date.now() + 30_000;
      !existsSync(join(gate, "reached"));
    ) {
      if (Date.now() > deadline)
        throw new Error("The hourly sweep never looked at the worktrees");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    // While it is held, a thread is archived and the owner cleans up now; once the git plugin
    // has that ask, the gate opens.
    await bb.api(
      "sawyer",
      "POST",
      `/api/v1/threads/${archived.id}/archive`,
      {},
    );
    const arrived = new Promise<void>((resolve) => {
      handedOn = resolve;
    });
    const asked = bb.api<WorktreeReport>(
      "sawyer",
      "POST",
      "/api/v1/worktrees/sweep",
      {},
    );
    await arrived;
    writeFileSync(join(gate, "open"), "");

    expect(await asked).toMatchObject({
      by: "now",
      results: [{ path: archivedPath, outcome: "removed", reason: "archived" }],
    });
    expect(existsSync(archivedPath)).toBe(false);
    expect(existsSync(stayingPath)).toBe(true);
  });
});
