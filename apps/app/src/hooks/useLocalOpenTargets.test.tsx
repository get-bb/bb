// @vitest-environment jsdom

import type { OpenInTargetRequest } from "@bb/host-daemon-contract";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useLocalOpenTargets } from "./useLocalOpenTargets";

const openWorkspace = vi.fn<(request: OpenInTargetRequest) => Promise<void>>();
const capabilities = {
  openDirectory: true,
  openFile: true,
  openFileAtLine: true,
  openFileAtColumn: true,
};

vi.mock("./useHostDaemon", () => ({
  useHostDaemon: () => ({ hasDaemon: true }),
}));

vi.mock("./useWorkspaceOpenTargets", () => ({
  useWorkspaceOpenTargets: () => ({
    fetchWorkspaceOpenTargetsForPath: null,
    isLoading: false,
    openWorkspace,
    workspaceOpenTargets: [
      {
        id: "vscode",
        kind: "editor",
        label: "VS Code",
        capabilities,
        remoteSshCapabilities: capabilities,
      },
    ],
  }),
}));

afterEach(() => {
  cleanup();
  openWorkspace.mockClear();
});

const remote = {
  kind: "remote-ssh",
  hostId: "host_remote",
  serverOrigin: "https://example.org",
} as const;

it("distinguishes an SSH directory from a file without a line number", async () => {
  const { result } = renderHook(() =>
    useLocalOpenTargets({ enabled: true, openContext: remote }),
  );
  const request = { path: "/work/client.web", lineNumber: null };
  await result.current.openPathInPreferredDirectoryTarget(request);
  await result.current.openPathInPreferredFileTarget(request);
  expect(openWorkspace.mock.calls.map(([call]) => call.path)).toEqual([
    "/work/client.web/",
    "/work/client.web",
  ]);
});

it("keeps an existing SSH directory separator", async () => {
  const { result } = renderHook(() =>
    useLocalOpenTargets({ enabled: true, openContext: remote }),
  );
  await result.current.openPathInDirectoryTarget({
    path: "/work/client.web/",
    lineNumber: null,
    rememberTarget: false,
    targetId: "vscode",
  });
  expect(openWorkspace).toHaveBeenCalledWith(
    expect.objectContaining({ path: "/work/client.web/" }),
  );
});

it("keeps local directory paths unchanged", async () => {
  const { result } = renderHook(() => useLocalOpenTargets({ enabled: true }));
  await result.current.openPathInPreferredDirectoryTarget({
    path: "/work/client.web",
    lineNumber: null,
  });
  expect(openWorkspace).toHaveBeenCalledWith(
    expect.objectContaining({ path: "/work/client.web" }),
  );
});
