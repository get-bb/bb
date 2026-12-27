// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ProjectBranchesResponse } from "@bb/server-contract";
import { readProjectBranchOptions } from "@/lib/project-branch-options";
import { HttpError } from "@bb/app-kit/api";
import { sdk } from "@bb/app-kit/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  usePluginBranches,
  usePluginCheckoutState,
} from "./usePluginBranchPickerState";

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigation: () => ({ data: undefined }),
}));

vi.mock("@bb/app-kit/sdk", () => ({
  sdk: { projects: { branches: vi.fn() } },
}));

vi.mock("@/lib/project-branch-options", () => ({
  readProjectBranchOptions: vi.fn(),
}));

vi.mock("@/hooks/useRealtimeSubscription", () => ({
  useProjectDetailRealtimeSubscription: vi.fn(),
}));

const BRANCHES = {
  branches: ["release"],
  branchesTruncated: false,
  checkout: { kind: "branch", branchName: "main", headSha: null },
  defaultBranch: "main",
  defaultBranchRelation: "equal",
  defaultWorktreeBaseBranch: null,
  isWorktree: false,
  hasUncommittedChanges: false,
  operation: { kind: "none" },
  originDefaultBranch: "origin/main",
  remoteBranches: [],
  remoteBranchesTruncated: false,
  selectedBranch: null,
} satisfies ProjectBranchesResponse;

describe("plugin branch picker state", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("leaves the pending state after a branch lookup fails on another machine", async () => {
    const { wrapper } = createQueryClientTestHarness();
    vi.mocked(readProjectBranchOptions)
      .mockResolvedValueOnce(BRANCHES)
      .mockRejectedValueOnce(
        new HttpError({
          status: 404,
          code: "invalid_request",
          message: "No source",
        }),
      );

    const { result, rerender } = renderHook(
      (hostId: string) =>
        usePluginCheckoutState({ hostId, projectId: "project-1" }),
      { wrapper, initialProps: "host-1" },
    );
    await waitFor(() => expect(result.current.currentBranch).toBe("main"));

    rerender("host-2");
    expect(result.current.isGit).toBeNull();
    expect(result.current.currentBranch).toBeNull();
    await waitFor(() => expect(result.current.isGit).toBe(false));
  });

  it("searches cached branches and refreshes them from the host", async () => {
    const { wrapper } = createQueryClientTestHarness();
    vi.mocked(readProjectBranchOptions).mockResolvedValueOnce(BRANCHES);
    vi.mocked(sdk.projects.branches).mockResolvedValueOnce({
      ...BRANCHES,
      remoteBranches: ["origin/release"],
    });

    const { result } = renderHook(
      () =>
        usePluginBranches({
          hostId: "host-1",
          projectId: "project-1",
          query: "release",
        }),
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.branches).toEqual(["release"]);
    });
    expect(readProjectBranchOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: "host-1",
        projectId: "project-1",
        query: "release",
      }),
    );

    await act(async () => {
      await result.current.refresh();
    });

    await waitFor(() => {
      expect(result.current.remoteBranches).toEqual(["origin/release"]);
    });
    expect(sdk.projects.branches).toHaveBeenCalledWith(
      expect.objectContaining({
        hostId: "host-1",
        projectId: "project-1",
        query: "release",
      }),
    );
  });

  it("only requests branches for the query a typist settles on", async () => {
    const { wrapper } = createQueryClientTestHarness();
    vi.mocked(readProjectBranchOptions).mockResolvedValue(BRANCHES);
    const { rerender } = renderHook(
      ({ query }: { query: string }) =>
        usePluginBranches({ hostId: "host-1", projectId: "project-1", query }),
      { wrapper, initialProps: { query: "" } },
    );
    await waitFor(() =>
      expect(readProjectBranchOptions).toHaveBeenCalledTimes(1),
    );

    for (const query of ["r", "re", "rel", "rele", "relea", "releas"]) {
      rerender({ query });
    }
    rerender({ query: "release" });

    await waitFor(() =>
      expect(readProjectBranchOptions).toHaveBeenCalledWith(
        expect.objectContaining({ query: "release" }),
      ),
    );
    expect(readProjectBranchOptions).toHaveBeenCalledTimes(2);
  });
});
