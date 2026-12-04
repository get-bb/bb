import type { EnvironmentThreadShell } from "~/model/state/shell";
import { describe, expect, it } from "vite-plus/test";

import { selectThreadRelationshipShells } from "./entities";

const shell = (id: string, parentThreadId: string | null = null) =>
  ({
    id,
    forkedFrom: null,
    lineage: {
      parentThreadId,
      relationshipToParent: parentThreadId === null ? null : "fork",
    },
  }) as unknown as EnvironmentThreadShell;

const threadId = "current" as EnvironmentThreadShell["id"];

describe("selectThreadRelationshipShells", () => {
  it("keeps the thread, its parent, its children and the sub-threads it started", () => {
    const threads = [
      shell("current", "parent"),
      shell("parent"),
      shell("child", "current"),
      shell("subagent-child"),
      shell("unrelated"),
      shell("grandchild", "child"),
    ];
    const subthreads = [
      { childThreadId: "subagent-child" as EnvironmentThreadShell["id"] },
    ];

    expect(
      selectThreadRelationshipShells(
        threadId,
        "parent" as EnvironmentThreadShell["id"],
        subthreads,
        threads,
      ).map((thread) => thread.id),
    ).toEqual(["current", "parent", "child", "subagent-child"]);
  });

  it("finds the parent from the shell before the thread's state is held", () => {
    const threads = [
      shell("current", "parent"),
      shell("parent"),
      shell("unrelated"),
    ];
    expect(
      selectThreadRelationshipShells(threadId, undefined, [], threads).map(
        (thread) => thread.id,
      ),
    ).toEqual(["current", "parent"]);
  });
});
