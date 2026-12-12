// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import type { WorkspaceOpenTarget } from "@bb/host-daemon-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenInTargetError } from "@/lib/api-host-daemon-open";
import { useLocalOpenTargets } from "./useLocalOpenTargets";

const mocks = vi.hoisted(() => ({
  openWorkspace: vi.fn(),
  toastError: vi.fn(),
  toastMessage: vi.fn(),
}));

const VSCODE_CAPABILITIES = {
  openDirectory: true,
  openFile: true,
  openFileAtLine: true,
};
const VSCODE: WorkspaceOpenTarget = {
  id: "vscode",
  label: "VS Code",
  capabilities: VSCODE_CAPABILITIES,
  remoteSshCapabilities: VSCODE_CAPABILITIES,
};
const GUIDANCE = "No SSH target configured for host host_remote.";
const FAILED = "Failed to open file locally";

vi.mock("./useWorkspaceOpenTargets", () => ({
  useWorkspaceOpenTargets: () => ({
    fetchWorkspaceOpenTargetsForPath: null,
    isLoading: false,
    openWorkspace: mocks.openWorkspace,
    workspaceOpenTargets: [VSCODE],
  }),
}));
vi.mock("./useHostDaemon", () => ({
  useHostDaemon: () => ({ hasDaemon: true }),
}));
vi.mock("@/components/ui/app-toast", () => ({
  appToast: { error: mocks.toastError, message: mocks.toastMessage },
}));

async function openRemote(
  code: string,
  open: (targets: ReturnType<typeof useLocalOpenTargets>) => Promise<boolean>,
): Promise<boolean> {
  mocks.openWorkspace.mockRejectedValue(
    new OpenInTargetError({ code, message: GUIDANCE }),
  );
  const { result } = renderHook(() =>
    useLocalOpenTargets({
      enabled: true,
      openContext: {
        kind: "remote-ssh",
        hostId: "host_remote",
        serverOrigin: "https://bb.example.test",
      },
    }),
  );
  let opened = false;
  await act(async () => {
    opened = await open(result.current);
  });
  return opened;
}

const request = { lineNumber: null, path: "/work/notes.md" };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useLocalOpenTargets on a host with no SSH target", () => {
  it("shows a default open in bb's preview instead of failing", async () => {
    const openFilePreview = vi.fn(() => true);
    const opened = await openRemote("remote_mapping_missing", (targets) =>
      targets.openPathInPreferredFileTarget({ ...request, openFilePreview }),
    );

    expect(opened).toBe(true);
    expect(openFilePreview).toHaveBeenCalledOnce();
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(mocks.toastMessage).toHaveBeenCalledWith(expect.any(String), {
      description: GUIDANCE,
    });
  });

  it.each([
    ["the preview cannot show the file", "remote_mapping_missing", false],
    ["the failure is not a missing SSH target", "target_unavailable", true],
  ])("keeps the error when %s", async (_case, code, previewResult) => {
    const openFilePreview = vi.fn(() => previewResult);
    const opened = await openRemote(code, (targets) =>
      targets.openPathInPreferredFileTarget({ ...request, openFilePreview }),
    );

    expect(opened).toBe(false);
    expect(mocks.toastError).toHaveBeenCalledWith(FAILED, {
      description: GUIDANCE,
    });
    expect(mocks.toastMessage).not.toHaveBeenCalled();
  });

  it("keeps the error for an explicit Open in <app> choice", async () => {
    await openRemote("remote_mapping_missing", (targets) =>
      targets.openPathInFileTarget({
        ...request,
        rememberTarget: false,
        targetId: "vscode",
      }),
    );

    expect(mocks.toastError).toHaveBeenCalledWith(FAILED, {
      description: GUIDANCE,
    });
  });
});
