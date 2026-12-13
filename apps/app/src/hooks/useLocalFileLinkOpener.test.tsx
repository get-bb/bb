// @vitest-environment jsdom

import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  useLocalFileLinkOpener,
  useThreadFileLinkOpener,
} from "./useLocalFileLinkOpener";

const mocks = vi.hoisted(() => ({
  openPathInFileTarget: vi.fn(async () => true),
  toastError: vi.fn(),
}));

vi.mock("@/hooks/useLiveFileOpenTargets", () => ({
  useLiveFileOpenTargets: (root: { hostId: string } | null) => ({
    fileOpenTargets: root === null ? [] : [{ id: "cursor" }],
    openPathInFileTarget: mocks.openPathInFileTarget,
  }),
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: (options?: { enabled?: boolean }) => ({
    data: options?.enabled === false ? undefined : { primaryHostId: "host_m4" },
  }),
}));

vi.mock("@/hooks/queries/host-queries", () => ({
  useHosts: () => ({
    data: [
      { id: "host_m4", name: "M4" },
      { id: "host_intel", name: "Intel" },
    ],
  }),
}));

vi.mock("@/hooks/queries/thread-panel-queries", () => ({
  useThreadStorageLocation: () => ({ data: undefined }),
}));

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { error: mocks.toastError },
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderOpener(hostId: string | null) {
  const openFilePreview = vi.fn(() => true);
  const { result } = renderHook(() =>
    useLocalFileLinkOpener({
      canOpenInEditor: true,
      hostId,
      openFilePreview,
      threadStorage: null,
      workspace: { environmentId: "env_1", rootPath: "/repo" },
    }),
  );
  return {
    openFilePreview,
    openLink: result.current.openLink,
    resolveLinkHostId: result.current.resolveLinkHostId,
  };
}

describe("useLocalFileLinkOpener", () => {
  it("opens editor links in the editor they name", () => {
    const { openFilePreview, openLink } = renderOpener("host_1");

    expect(
      openLink({
        lineRange: { startLineNumber: 7, endLineNumber: 9 },
        openTargetId: "cursor",
        machine: null,
        path: "/repo/src/a.ts",
      }),
    ).toBe(true);

    expect(mocks.openPathInFileTarget).toHaveBeenCalledWith({
      lineNumber: 7,
      path: "/repo/src/a.ts",
      rememberTarget: false,
      targetId: "cursor",
    });
    expect(openFilePreview).not.toHaveBeenCalled();
  });

  it("previews workspace files with the caller's viewer", () => {
    const { openFilePreview, openLink } = renderOpener("host_1");

    openLink(
      {
        lineRange: null,
        openTargetId: null,
        machine: null,
        path: "/repo/README.md",
      },
      { viewer: "builtin" },
    );

    expect(openFilePreview).toHaveBeenCalledWith({
      target: { kind: "workspace", environmentId: "env_1", path: "README.md" },
      location: null,
      viewer: "builtin",
    });
  });

  it("explains a path outside every root when there is no machine", () => {
    const { openFilePreview, openLink } = renderOpener(null);

    expect(
      openLink({
        lineRange: null,
        openTargetId: null,
        machine: null,
        path: "/etc/hosts",
      }),
    ).toBe(true);

    expect(mocks.toastError).toHaveBeenCalledWith(
      "Failed to open file locally",
      expect.objectContaining({ description: expect.any(String) }),
    );
    expect(openFilePreview).not.toHaveBeenCalled();
  });
});

describe("machine-prefixed links", () => {
  it("open on the named machine instead of the thread's workspace", () => {
    const { openFilePreview, openLink, resolveLinkHostId } =
      renderOpener("host_m4");

    expect(
      openLink({
        lineRange: { startLineNumber: 2, endLineNumber: 2 },
        openTargetId: null,
        machine: "intel",
        path: "/repo/README.md",
      }),
    ).toBe(true);

    expect(openFilePreview).toHaveBeenCalledWith({
      target: { kind: "host", hostId: "host_intel", path: "/repo/README.md" },
      location: { kind: "range", startLine: 2, endLine: 2 },
    });
    expect(resolveLinkHostId({ machine: "intel" })).toBe("host_intel");
    expect(resolveLinkHostId({ machine: null })).toBe("host_m4");
  });

  it("refuse a machine bb does not know", () => {
    const { openFilePreview, openLink, resolveLinkHostId } =
      renderOpener("host_m4");

    openLink({
      lineRange: null,
      openTargetId: null,
      machine: "M9",
      path: "/repo/README.md",
    });

    expect(openFilePreview).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith(
      "Failed to open file locally",
      { description: "No machine is named M9." },
    );
    expect(resolveLinkHostId({ machine: "M9" })).toBeNull();
  });
});

describe("useThreadFileLinkOpener", () => {
  function renderThreadOpener(isHostless: boolean) {
    const openFilePreview = vi.fn(() => true);
    const { result } = renderHook(() =>
      useThreadFileLinkOpener({
        environment: undefined,
        isHostless,
        openFilePreview,
        threadId: "thr_1",
      }),
    );
    return {
      hostId: result.current.hostId,
      openFilePreview,
      openLink: result.current.openLink,
    };
  }

  it("opens a machine link of a thread with no environment on that machine", () => {
    const { openFilePreview, openLink } = renderThreadOpener(true);

    openLink({
      lineRange: null,
      openTargetId: null,
      machine: "Intel",
      path: "/Users/me/report.md",
    });

    expect(openFilePreview).toHaveBeenCalledWith({
      target: {
        kind: "host",
        hostId: "host_intel",
        path: "/Users/me/report.md",
      },
      location: null,
    });
  });

  it("opens a link of a thread with no environment on the server's machine", () => {
    const { hostId, openFilePreview, openLink } = renderThreadOpener(true);
    expect(hostId).toBe("host_m4");

    openLink({
      lineRange: { startLineNumber: 4, endLineNumber: 4 },
      openTargetId: null,
      machine: null,
      path: "/Users/me/report.md",
    });

    expect(openFilePreview).toHaveBeenCalledWith({
      target: { kind: "host", hostId: "host_m4", path: "/Users/me/report.md" },
      location: { kind: "range", startLine: 4, endLine: 4 },
    });
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("does not guess a machine while a thread's environment is loading", () => {
    const { hostId, openFilePreview, openLink } = renderThreadOpener(false);
    expect(hostId).toBeNull();

    openLink({
      lineRange: null,
      openTargetId: null,
      machine: null,
      path: "/Users/me/a.md",
    });

    expect(openFilePreview).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalled();
  });
});
