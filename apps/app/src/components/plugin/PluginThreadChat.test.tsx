// @vitest-environment jsdom

import { LazyPluginThreadChat } from "./LazyPluginThreadChat";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { pluginSdkAppImplementation } from "@/lib/plugin-sdk-app-impl";
import { ThreadTimelineNavigationProvider } from "@/components/thread/timeline/ThreadTimelineNavigationContext";
import type { ThreadTimelineLocalFileLinkHandler } from "@/components/thread/timeline/types";
import { AppNavigationHostProvider } from "@/lib/app-navigation-host";
import { usePanelFiles } from "@/components/secondary-panel/usePanelFiles";
import { parseLocalFileHref } from "@/components/ui/markdown-local-file-link";
import { threadStorageLocationQueryKey } from "@/hooks/queries/query-keys";
import { useLocalFileLinkOpener } from "@/hooks/useLocalFileLinkOpener";
import { PluginSlotMount } from "./PluginSlotMount";

await LazyPluginThreadChat.preload();

const mocks = vi.hoisted(() => ({
  threadScreenProps: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/sdk", () => ({
  sdk: {
    threads: { get: vi.fn() },
    environments: { get: vi.fn() },
    hosts: { list: vi.fn(async () => []) },
    providers: { list: vi.fn(async () => []) },
  },
  BbHttpError: class BbHttpError extends Error {
    status: number;
    constructor(status: number) {
      super(`http ${status}`);
      this.status = status;
    }
  },
}));

vi.mock("@/hooks/useRealtimeSubscription", () => ({
  useHostListRealtimeSubscription: vi.fn(),
  useThreadDetailRealtimeSubscription: vi.fn(),
  useThreadTimelineRealtimeSubscription: vi.fn(),
  useThreadListRealtimeSubscription: vi.fn(),
  useEnvironmentDetailRealtimeSubscription: vi.fn(),
  useSystemRealtimeSubscription: vi.fn(),
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({ isLocalDaemonHost: () => true }),
}));

vi.mock("@/views/thread-detail/ThreadScreen", async () => {
  const { useThreadTimelineNavigation } =
    await import("@/components/thread/timeline/ThreadTimelineNavigationContext");
  return {
    ThreadScreen: function ThreadScreen(props: Record<string, unknown>) {
      mocks.threadScreenProps.push({
        ...props,
        navigation: useThreadTimelineNavigation(),
      });
      return <div data-testid="thread-screen" />;
    },
  };
});

vi.mock("@/components/thread/timeline", () => ({
  useThreadTimelineController: () => ({ timelineRows: [] }),
}));

const THREAD_FIXTURE = {
  id: "thr_demo",
  projectId: "proj_demo",
  providerId: "provider_demo",
  environmentId: null,
  status: "active",
  runtime: { displayStatus: "idle" },
};

function DemoPluginPage({ threadId }: { threadId: string }) {
  const ThreadChat = pluginSdkAppImplementation.ThreadChat;
  return <ThreadChat threadId={threadId} variant="compact" />;
}

function DemoPluginPageWithExtensions({
  threadId,
  run,
}: {
  threadId: string;
  run: () => void;
}) {
  const ThreadChat = pluginSdkAppImplementation.ThreadChat;
  return (
    <ThreadChat
      threadId={threadId}
      variant="compact"
      leadingContent={<div data-testid="replying-to">Replying to</div>}
      messageActions={[
        {
          id: "send-to-main",
          title: "Send to main thread",
          icon: "ArrowTurnBackward",
          roles: ["assistant"],
          run,
        },
      ]}
    />
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

beforeEach(() => {
  mocks.threadScreenProps = [];
  vi.mocked(sdk.threads.get).mockResolvedValue(THREAD_FIXTURE as never);
});

describe("PluginThreadChat", () => {
  it("gives a plugin page a working query client and sdk-backed thread context", async () => {
    const { wrapper: Wrapper } = createQueryClientTestHarness();
    render(
      <Wrapper>
        <MemoryRouter>
          <PluginSlotMount pluginId="demo" slotKind="navPanel" slotId="page">
            <DemoPluginPage threadId="thr_demo" />
          </PluginSlotMount>
        </MemoryRouter>
      </Wrapper>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("thread-screen")).toBeTruthy(),
    );
    expect(sdk.threads.get).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: "thr_demo" }),
    );
    const props = mocks.threadScreenProps.at(-1)!;
    expect(props.projectId).toBe("proj_demo");
    expect(props.thread).toEqual(
      expect.objectContaining({ id: "thr_demo", providerId: "provider_demo" }),
    );
    expect(props.presentation).toEqual({
      kind: "panel",
      layout: "contained",
      measure: "panel",
      tone: "sidebar",
    });
    expect(props.composer).toEqual(
      expect.objectContaining({
        contextEnvironmentId: null,
        permissionPolicy: "snapshot",
      }),
    );
  });

  it("uses the surrounding thread detail navigation for timeline links", async () => {
    const { wrapper: Wrapper } = createQueryClientTestHarness();
    const onOpenLocalFileLink = vi.fn(() => true);
    const workspaceMentionHandler = vi.fn();
    const resolveMentionLink = vi.fn(() => workspaceMentionHandler);

    render(
      <Wrapper>
        <MemoryRouter>
          <ThreadTimelineNavigationProvider
            environmentId={null}
            hostId={null}
            onOpenLocalFileLink={onOpenLocalFileLink}
            resolveMentionLink={resolveMentionLink}
            workspaceRootPath="/workspace"
          >
            <DemoPluginPage threadId="thr_demo" />
          </ThreadTimelineNavigationProvider>
        </MemoryRouter>
      </Wrapper>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("thread-screen")).toBeTruthy(),
    );
    const props = mocks.threadScreenProps.at(-1)!;
    expect(props.navigation).toEqual(
      expect.objectContaining({ workspaceRootPath: "/workspace" }),
    );

    const embeddedResolveMentionLink = props.resolveMentionLink as (resource: {
      kind: "path";
      source: "workspace";
      entryKind: "file";
      path: string;
      label: string;
    }) => (() => void) | null;
    const workspaceMention = {
      kind: "path" as const,
      source: "workspace" as const,
      entryKind: "file" as const,
      path: "README.md",
      label: "README.md",
    };
    expect(embeddedResolveMentionLink(workspaceMention)).toBe(
      workspaceMentionHandler,
    );
    expect(resolveMentionLink).toHaveBeenCalledWith(workspaceMention);
  });

  it("previews an embedded thread's storage path in the surrounding panel", async () => {
    const { wrapper: Wrapper, queryClient } = createQueryClientTestHarness();
    const environmentId = "env_demo";
    const hostId = "host_demo";
    vi.mocked(sdk.threads.get).mockResolvedValue({
      ...THREAD_FIXTURE,
      environmentId,
    } as never);
    vi.mocked(sdk.environments.get).mockResolvedValue({
      id: environmentId,
      hostId,
      path: "/workspace",
      updatedAt: 1,
    } as never);
    queryClient.setQueryData(threadStorageLocationQueryKey("thr_demo"), {
      hostId,
      storageRootPath: "/artifacts/child",
    });
    const openTab = vi.fn();
    const reveal = vi.fn();
    function ParentPanel() {
      const { openFilePreview } = usePanelFiles({
        available: true,
        openTab,
        reveal,
        scope: { threadId: "thr_parent", environmentId, hostId, worktrees: [] },
      });
      const { openLink } = useLocalFileLinkOpener({
        canOpenInEditor: false,
        hostId,
        openFilePreview,
        workspace: { environmentId, rootPath: "/workspace" },
        threadStorage: {
          threadId: "thr_parent",
          rootPath: "/artifacts/parent",
        },
      });
      return (
        <ThreadTimelineNavigationProvider
          environmentId={environmentId}
          hostId={hostId}
          threadId="thr_parent"
          onOpenLocalFileLink={openLink}
          resolveMentionLink={() => null}
          workspaceRootPath="/workspace"
        >
          <AppNavigationHostProvider capabilities={{ openFilePreview }}>
            <DemoPluginPage threadId="thr_demo" />
          </AppNavigationHostProvider>
        </ThreadTimelineNavigationProvider>
      );
    }
    render(
      <Wrapper>
        <MemoryRouter>
          <ParentPanel />
        </MemoryRouter>
      </Wrapper>,
    );
    await waitFor(() =>
      expect(mocks.threadScreenProps.at(-1)?.navigation).toEqual(
        expect.objectContaining({ hostId }),
      ),
    );
    const navigation = mocks.threadScreenProps.at(-1)!.navigation as {
      onOpenLocalFileLink: ThreadTimelineLocalFileLinkHandler;
    };
    const link = parseLocalFileHref({
      absoluteLinks: { kind: "trusted-host" },
      href: "file:///artifacts/child/notes.md#L4",
    });
    expect(navigation.onOpenLocalFileLink(link!)).toBe(true);
    expect(openTab).toHaveBeenCalledWith(
      {
        kind: "host-file-preview",
        tab: {
          path: "/artifacts/child/notes.md",
          lineRange: { startLineNumber: 4, endLineNumber: 4 },
        },
      },
      undefined,
    );
    expect(reveal).toHaveBeenCalledOnce();
  });

  it("opens file links through app navigation outside the thread detail view", async () => {
    const { wrapper: Wrapper } = createQueryClientTestHarness();
    vi.mocked(sdk.threads.get).mockResolvedValue({
      ...THREAD_FIXTURE,
      environmentId: "env_demo",
    } as never);
    vi.mocked(sdk.environments.get).mockResolvedValue({
      id: "env_demo",
      hostId: "host_demo",
      path: "/workspace",
      updatedAt: 1,
    } as never);
    const openFilePreview = vi.fn(() => true);

    render(
      <Wrapper>
        <MemoryRouter>
          <AppNavigationHostProvider capabilities={{ openFilePreview }}>
            <DemoPluginPage threadId="thr_demo" />
          </AppNavigationHostProvider>
        </MemoryRouter>
      </Wrapper>,
    );

    await waitFor(() =>
      expect(mocks.threadScreenProps.at(-1)?.navigation).toEqual(
        expect.objectContaining({ workspaceRootPath: "/workspace" }),
      ),
    );
    const timelineHost = mocks.threadScreenProps.at(-1)!.navigation as {
      onOpenLocalFileLink: ThreadTimelineLocalFileLinkHandler;
    };
    const lineRange = { startLineNumber: 3, endLineNumber: 5 };

    timelineHost.onOpenLocalFileLink({
      lineRange,
      openTargetId: null,
      path: "/workspace/docs/erd.mmd",
    });
    timelineHost.onOpenLocalFileLink({
      lineRange: null,
      openTargetId: null,
      path: "/workspace-sibling/notes.md",
    });
    timelineHost.onOpenLocalFileLink({
      lineRange: null,
      openTargetId: "cursor",
      path: "/workspace/src/index.ts",
    });

    expect(openFilePreview.mock.calls).toEqual([
      [
        {
          target: {
            kind: "workspace",
            environmentId: "env_demo",
            path: "docs/erd.mmd",
          },
          location: { kind: "range", startLine: 3, endLine: 5 },
        },
      ],
      [
        {
          target: {
            kind: "host",
            hostId: "host_demo",
            path: "/workspace-sibling/notes.md",
          },
          location: null,
        },
      ],
      [
        {
          target: {
            kind: "workspace",
            environmentId: "env_demo",
            path: "src/index.ts",
          },
          location: null,
        },
      ],
    ]);
  });

  it("keeps running a retired messageActions list as instance message actions and warns once", async () => {
    const { wrapper: Wrapper } = createQueryClientTestHarness();
    const run = vi.fn();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(
      <Wrapper>
        <MemoryRouter>
          <PluginSlotMount pluginId="demo" slotKind="navPanel" slotId="page">
            <DemoPluginPageWithExtensions threadId="thr_demo" run={run} />
          </PluginSlotMount>
        </MemoryRouter>
      </Wrapper>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("thread-screen")).toBeTruthy(),
    );
    const timelineHost = mocks.threadScreenProps.at(-1)!.timelineHost as Record<
      string,
      unknown
    >;
    expect(timelineHost.leadingContent).toBeTruthy();
    const actions = timelineHost.instanceMessageActions as Array<
      Record<string, unknown>
    >;
    expect(actions).toHaveLength(1);
    expect(actions[0]).toEqual(
      expect.objectContaining({
        id: "thread-chat/send-to-main",
        pluginId: "demo",
        icon: "ArrowTurnBackward",
        title: "Send to main thread",
        experimental_placement: "inline",
      }),
    );
    const retiredWarnings = warn.mock.calls.filter(([message]) =>
      String(message).includes('ThreadChat "messageActions" is retired'),
    );
    expect(retiredWarnings).toHaveLength(1);
    expect(String(retiredWarnings[0]![0])).toContain("[plugin:demo]");
    warn.mockRestore();
  });
});
