import { describe, expect, it } from "vitest";
import {
  findWorktreeForPath,
  resolvePickedWorktree,
  resolveWorktreeFileLink,
  resolveWorktreeFileReference,
  type ThreadWorktree,
} from "./thread-worktrees";

function worktree(overrides: Partial<ThreadWorktree> & { id: string }) {
  return {
    hostId: "host_one",
    path: `/work/${overrides.id}`,
    tag: overrides.id,
    unavailableLabel: null,
    ...overrides,
  } satisfies ThreadWorktree;
}

function link(path: string) {
  return {
    href: path,
    path,
    lineRange: { startLineNumber: 4, endLineNumber: 6 },
    openTargetId: null,
  };
}

describe("resolvePickedWorktree", () => {
  const paused = worktree({ id: "env_paused", unavailableLabel: "Paused" });
  const first = worktree({ id: "env_first" });
  const second = worktree({ id: "env_second" });

  it("uses the worktree the person picked while it can be used", () => {
    expect(resolvePickedWorktree([first, second], "env_second")).toBe(second);
  });

  it("falls back to the first usable worktree when nothing is picked, or the pick is gone or cannot be used", () => {
    expect(resolvePickedWorktree([paused, first, second], null)).toBe(first);
    expect(resolvePickedWorktree([first, second], "env_removed")).toBe(first);
    expect(resolvePickedWorktree([first, paused], "env_paused")).toBe(first);
  });

  it("gives none when no worktree can be used", () => {
    expect(resolvePickedWorktree([paused], "env_paused")).toBeNull();
    expect(resolvePickedWorktree([], null)).toBeNull();
  });
});

describe("findWorktreeForPath", () => {
  it("picks the innermost worktree that holds the path", () => {
    const outer = worktree({ id: "env_outer", path: "/work/repo" });
    const inner = worktree({
      id: "env_inner",
      path: "/work/repo/.worktrees/feature",
    });
    expect(
      findWorktreeForPath(
        [outer, inner],
        "/work/repo/.worktrees/feature/src/a.ts",
      ),
    ).toEqual({ worktree: inner, relativePath: "src/a.ts" });
    expect(findWorktreeForPath([outer, inner], "/work/repo/src/a.ts")).toEqual({
      worktree: outer,
      relativePath: "src/a.ts",
    });
  });

  it("matches no worktree for its own root, a sibling with the same prefix, or a worktree without a path", () => {
    const repo = worktree({ id: "env_repo", path: "/work/repo" });
    const pathless = worktree({ id: "env_pathless", path: null });
    expect(findWorktreeForPath([repo, pathless], "/work/repo")).toBeNull();
    expect(
      findWorktreeForPath([repo, pathless], "/work/repo-two/a.ts"),
    ).toBeNull();
  });
});

describe("resolveWorktreeFileLink", () => {
  const one = worktree({ id: "env_one", hostId: "host_one" });
  const two = worktree({ id: "env_two", hostId: "host_two" });

  it("opens a path inside a worktree as a file of that worktree, at the linked lines", () => {
    expect(
      resolveWorktreeFileLink([one, two], link("/work/env_two/src/a.ts")),
    ).toEqual({
      target: { kind: "workspace", environmentId: "env_two", path: "src/a.ts" },
      location: { kind: "range", startLine: 4, endLine: 6 },
    });
  });

  it("opens a path outside every worktree on the machine when all worktrees are on one", () => {
    expect(
      resolveWorktreeFileLink(
        [one, worktree({ id: "env_three" })],
        link("/etc/hosts"),
      ),
    ).toEqual({
      target: { kind: "host", hostId: "host_one", path: "/etc/hosts" },
      location: { kind: "range", startLine: 4, endLine: 6 },
    });
  });

  it("does not guess a machine for a path outside every worktree when the worktrees are on several", () => {
    expect(resolveWorktreeFileLink([one, two], link("/etc/hosts"))).toBeNull();
  });

  it("leaves relative paths and threads without worktrees to the thread's own opener", () => {
    expect(resolveWorktreeFileLink([one], link("src/a.ts"))).toBeNull();
    expect(resolveWorktreeFileLink([], link("/work/env_one/a.ts"))).toBeNull();
  });
});

describe("resolveWorktreeFileReference", () => {
  const one = worktree({ id: "env_one", hostId: "host_one" });
  const two = worktree({ id: "env_two", hostId: "host_two" });
  const lineRange = { startLineNumber: 4, endLineNumber: 6 };

  it("puts a path inside a worktree on that worktree's machine", () => {
    expect(
      resolveWorktreeFileReference([one, two], link("/work/env_two/src/a.ts")),
    ).toEqual({
      hostId: "host_two",
      path: "/work/env_two/src/a.ts",
      lineRange,
    });
  });

  it("puts a path outside every worktree on the one machine they share", () => {
    expect(
      resolveWorktreeFileReference(
        [one, worktree({ id: "env_three" })],
        link("/etc/hosts"),
      ),
    ).toEqual({ hostId: "host_one", path: "/etc/hosts", lineRange });
  });

  it("names no machine where opening the link would not pick one", () => {
    expect(
      resolveWorktreeFileReference([one, two], link("/etc/hosts")),
    ).toBeNull();
    expect(resolveWorktreeFileReference([one], link("src/a.ts"))).toBeNull();
  });
});
