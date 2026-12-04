// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  renderSlot,
  type PluginRpcTestHandlers,
} from "@get-bb/plugin-sdk/testing/app";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import { gitRpcContract } from "../rpc-contract.js";
import { ChangedFilesList, useChangedFileActions } from "./changed-files.js";
import type { WorkspaceChangedFilesSection } from "./workspace-change-summary.js";
import type { WorkspaceFileStatus } from "../contract.js";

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
    const rpc: Partial<PluginRpcTestHandlers<typeof gitRpcContract>> = {
      repos: () => ({
        repos: [{ label: "", rootPath: "/code/app", source: "main" }],
      }),
    };
    const rendered = renderSlot(
      { component: () => <Harness environmentId="env-changed-sub" /> },
      {},
      {
        rpc: rpc as PluginRpcTestHandlers<typeof gitRpcContract>,
        experimental_rpcContract: gitRpcContract,
        pluginId: "bb--git",
        sdk: {
          environments: {
            get: async () => ({
              path: "/code/app/frontend",
              hostId: "host-1",
            }),
          },
        } as never,
      },
    );

    await waitFor(() =>
      expect(rendered.rpcCalls.some((call) => call.method === "repos")).toBe(
        true,
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: /New\.vue/ }));
    fireEvent.click(screen.getByRole("button", { name: /api\.py/ }));
    fireEvent.click(screen.getByRole("button", { name: /Old\.vue/ }));
    fireEvent.click(screen.getByRole("button", { name: /old\.py/ }));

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
});
