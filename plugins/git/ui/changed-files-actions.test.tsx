// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderSlot } from "@get-bb/plugin/bb-only/testing/app";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import { ChangedFilesList, useChangedFileActions } from "./changed-files.js";
import type { WorkspaceChangedFilesSection } from "./workspace-change-summary.js";
import type { WorkspaceFileStatus } from "../contract.js";
import {
  gitService,
  threadContext,
  type GitHandlers,
} from "./test-thread-context.js";

afterEach(cleanup);

function Harness({ environmentId }: { environmentId: string }) {
  const actions = useChangedFileActions(environmentId);
  const files: WorkspaceFileStatus[] = [
    {
      path: "frontend/src/Old.vue",
      status: "D",
      insertions: 0,
      deletions: 1,
    },
    {
      path: "backend/old.py",
      status: "D",
      insertions: 0,
      deletions: 1,
    },
    {
      path: "frontend/src/New.vue",
      status: "A",
      insertions: 1,
      deletions: 0,
    },
    {
      path: "backend/api.py",
      status: "A",
      insertions: 1,
      deletions: 0,
    },
  ];
  const section: WorkspaceChangedFilesSection<WorkspaceFileStatus> = {
    kind: "uncommitted",
    label: "Uncommitted files",
    files,
    mergeBaseRef: null,
    stats: {
      files,
      insertions: 2,
      deletions: 2,
      lineStatsComplete: true,
      fileCount: 4,
    },
  };
  return (
    <TooltipProvider>
      <ChangedFilesList section={section} actions={actions} />
    </TooltipProvider>
  );
}

describe("useChangedFileActions in a git subdirectory", () => {
  it("opens files using workspace-relative, host, or diff targets", async () => {
    const repos = vi.fn<NonNullable<GitHandlers["repos"]>>(() => ({
      repos: [{ label: "", rootPath: "/code/app", source: "main" }],
    }));
    const rpc = { repos };
    const rendered = renderSlot(
      { component: () => <Harness environmentId="env-changed-sub" /> },
      {},
      {
        services: [gitService(rpc)],
        pluginId: "bb--git",
        appContext: threadContext(
          {},
          { path: "/code/app/frontend", hostId: "host-1" },
        ),
      },
    );

    const added = await screen.findByRole("button", { name: /New\.vue/ });
    expect(repos).not.toHaveBeenCalled();
    fireEvent.click(added);
    await waitFor(() => expect(rendered.navigateCalls).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: /api\.py/ }));
    await waitFor(() => expect(rendered.navigateCalls).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: /Old\.vue/ }));
    await waitFor(() => expect(rendered.navigateCalls).toHaveLength(3));
    fireEvent.click(screen.getByRole("button", { name: /old\.py/ }));

    await waitFor(() =>
      expect(rendered.experimental_panelCalls).toHaveLength(1),
    );
    expect(repos).toHaveBeenCalledTimes(4);
    expect(rendered.navigateCalls).toEqual([
      {
        method: "experimental_openFilePreview",
        options: {
          target: {
            kind: "workspace",
            environmentId: "env-changed-sub",
            path: "src/New.vue",
          },
          location: null,
        },
      },
      {
        method: "experimental_openFilePreview",
        options: {
          target: {
            kind: "host",
            hostId: "host-1",
            path: "/code/app/backend/api.py",
          },
          location: null,
        },
      },
      {
        method: "experimental_openFilePreview",
        options: {
          target: {
            kind: "workspace",
            environmentId: "env-changed-sub",
            path: "src/Old.vue",
            experimental_ref: "HEAD",
          },
          location: null,
        },
      },
    ]);
    expect(rendered.experimental_panelCalls).toEqual([
      {
        method: "openTab",
        options: expect.objectContaining({
          target: { kind: "file", path: "backend/old.py" },
        }),
      },
    ]);
  });
  it("ignores a late target after the environment view unmounts", async () => {
    let finish!: () => void;
    const pending = new Promise<{ repos: [] }>((resolve) => {
      finish = () => resolve({ repos: [] });
    });
    const repos = vi.fn(() => pending);
    const rendered = renderSlot(
      { component: () => <Harness environmentId="env-delayed" /> },
      {},
      {
        services: [gitService({ repos })],
        pluginId: "bb--git",
        appContext: threadContext(),
      },
    );
    fireEvent.click(await screen.findByRole("button", { name: /New\.vue/ }));
    await waitFor(() => expect(repos).toHaveBeenCalledTimes(1));
    cleanup();
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(rendered.navigateCalls).toEqual([]);
  });
  it("falls back to the diff rather than guessing the workspace path when discovery fails", async () => {
    const rendered = renderSlot(
      { component: () => <Harness environmentId="env-failed" /> },
      {},
      {
        services: [
          gitService({
            repos: async () => {
              throw new Error("offline");
            },
          }),
        ],
        pluginId: "bb--git",
        appContext: threadContext(),
      },
    );
    fireEvent.click(await screen.findByRole("button", { name: /Old\.vue/ }));
    await waitFor(() =>
      expect(rendered.experimental_panelCalls).toHaveLength(1),
    );
    expect(rendered.navigateCalls).toEqual([]);
  });
});
