import type { OrchestrationV2TurnItemStatus } from "@bb-box/agents-shared/types";
import { describe, expect, it } from "vite-plus/test";
import {
  subagentGroupSummary,
  resolveSubagentWorkspace,
  subagentDetailPreview,
} from "./subagentDisplay.js";

describe("subagentGroupSummary", () => {
  it.each(["pending", "running", "waiting"] as const)(
    "keeps a mixed group live while a member is %s",
    (status) => {
      expect(
        subagentGroupSummary([{ status: "completed" }, { status }]),
      ).toEqual({
        label: "Kicked off 2 subagents",
        active: true,
        failed: false,
      });
    },
  );

  it("settles the label without disguising a failed member as success", () => {
    const statuses: OrchestrationV2TurnItemStatus[] = [
      "completed",
      "failed",
      "cancelled",
      "interrupted",
    ];
    expect(
      subagentGroupSummary(statuses.map((status) => ({ status }))),
    ).toEqual({
      label: "Ran 4 subagents",
      active: false,
      failed: true,
    });
  });

  it("uses a singular label for one idle member", () => {
    expect(subagentGroupSummary([{ status: "idle" }])).toEqual({
      label: "Ran 1 subagent",
      active: false,
      failed: false,
    });
  });
});

describe("resolveSubagentWorkspace", () => {
  const parentThread = { worktreePath: null };
  const parentProject = { workspaceRoot: "/repo" };

  it("shows the branch when the child has a different workspace", () => {
    expect(
      resolveSubagentWorkspace({
        parentThread,
        parentProject,
        childThread: {
          branch: "fix/agents",
          worktreePath: "/worktrees/agents",
        },
        childProject: { workspaceRoot: "/other" },
      }),
    ).toEqual([{ label: "Branch", value: "fix/agents" }]);
  });

  it("labels a detached worktree or another project workspace without a branch", () => {
    expect(
      resolveSubagentWorkspace({
        parentThread,
        parentProject,
        childThread: { branch: null, worktreePath: "/worktrees/agents" },
      }),
    ).toEqual([{ label: "Worktree", value: "agents" }]);
    expect(
      resolveSubagentWorkspace({
        parentThread,
        parentProject,
        childProject: { workspaceRoot: "/other" },
      }),
    ).toEqual([{ label: "Workspace", value: "other" }]);
  });

  it("hides redundant workspace metadata and tolerates unavailable child shells", () => {
    expect(
      resolveSubagentWorkspace({
        parentThread,
        parentProject,
        childThread: { branch: "main", worktreePath: "/repo" },
        childProject: { workspaceRoot: "/repo" },
      }),
    ).toEqual([]);
    expect(resolveSubagentWorkspace({ parentThread, parentProject })).toEqual(
      [],
    );
  });
});

describe("subagentDetailPreview", () => {
  it("prefers progress for live work and results for settled work", () => {
    const details = {
      progress: "Reading files",
      result: "Found two\n  problems",
    };
    expect(subagentDetailPreview({ ...details, status: "running" })).toBe(
      "Reading files",
    );
    expect(subagentDetailPreview({ ...details, status: "completed" })).toBe(
      "Found two problems",
    );
    expect(
      subagentDetailPreview({
        status: "failed",
        progress: "Last progress",
        result: " ",
      }),
    ).toBe("Last progress");
    expect(subagentDetailPreview({ status: "pending" })).toBeNull();
  });
});
