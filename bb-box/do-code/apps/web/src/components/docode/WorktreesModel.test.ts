import { describe, expect, it } from "vite-plus/test";

import {
  byMachine,
  formatBytes,
  mergedOrOrphaned,
  summarize,
  type Worktree,
} from "./WorktreesModel";

const worktree = (change: Partial<Worktree>): Worktree => ({
  machineId: "m1",
  machine: "bee",
  path: "/home/me/worktrees/app/one",
  repository: "/home/me/app",
  branch: "one",
  threadId: "thr_1",
  thread: { id: "thr_1", title: "One", status: "idle", archivedAt: null, settledAt: null },
  dirty: 0,
  ahead: 0,
  size: null,
  lastActivity: null,
  inUse: false,
  ...change,
});

describe("worktrees", () => {
  it("picks merged and orphaned ones with nothing in them", () => {
    const merged = worktree({
      path: "/a",
      pr: { url: "https://github.com/o/r/pull/1", number: 1, state: "merged" },
    });
    const orphan = worktree({ path: "/b", thread: null });
    const dirtyOrphan = worktree({ path: "/c", thread: null, dirty: 2 });
    const busyOrphan = worktree({ path: "/d", thread: null, inUse: true });
    const live = worktree({ path: "/e" });
    expect(mergedOrOrphaned([merged, orphan, dirtyOrphan, busyOrphan, live])).toEqual([
      merged,
      orphan,
    ]);
  });

  it("groups by machine, in order", () => {
    const groups = byMachine([
      worktree({ machine: "omarchy", path: "/z" }),
      worktree({ machine: "bee", path: "/b" }),
      worktree({ machine: "bee", path: "/a" }),
    ]);
    expect(groups.map(([machine, list]) => [machine, list.map((one) => one.path)])).toEqual([
      ["bee", ["/a", "/b"]],
      ["omarchy", ["/z"]],
    ]);
  });

  it("says what a run came to in a line", () => {
    const base = { machineId: "m1", machine: "bee", branch: null, reason: "" };
    expect(summarize([])).toBe("Nothing to remove");
    expect(
      summarize([
        { ...base, path: "/a", outcome: "removed", bytes: 2 * 1024 ** 3 },
        { ...base, path: "/b", outcome: "kept", reason: "uncommitted changes" },
      ]),
    ).toBe("1 removed, 2.0 GB · 1 kept");
    expect(formatBytes(5 * 1024 ** 2)).toBe("5 MB");
  });
});
