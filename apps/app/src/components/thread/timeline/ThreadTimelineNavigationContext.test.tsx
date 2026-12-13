// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarkdownPreview } from "@/components/ui/markdown-preview";
import { useThreadFileLinkOpener } from "@/hooks/useLocalFileLinkOpener";
import { createMarkdownLocalFileHostTestWrapper } from "@/test/fixtures/markdown-local-file-host";
import {
  ThreadTimelineNavigationProvider,
  useMessageLinkRouting,
} from "./ThreadTimelineNavigationContext";

vi.mock("@/hooks/useLiveFileOpenTargets", () => ({
  useLiveFileOpenTargets: () => ({
    fileOpenTargets: [],
    openPathInFileTarget: vi.fn(async () => true),
  }),
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: (options?: { enabled?: boolean }) => ({
    data: options?.enabled === false ? undefined : { primaryHostId: "host_m4" },
  }),
}));

vi.mock("@/hooks/queries/thread-panel-queries", () => ({
  useThreadStorageLocation: () => ({ data: undefined }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const REPORT = "/Users/me/.bb/thread-storage/thr_dcwivn5n8w/REPORT.md";

function Message({ content }: { content: string }) {
  return (
    <MarkdownPreview
      content={content}
      linkRouting={useMessageLinkRouting("thr_hostless")}
    />
  );
}

function HostlessThread({
  content,
  openFilePreview,
}: {
  content: string;
  openFilePreview: () => boolean;
}) {
  const { hostId, openLink } = useThreadFileLinkOpener({
    environment: undefined,
    isHostless: true,
    openFilePreview,
    threadId: "thr_hostless",
  });
  return (
    <ThreadTimelineNavigationProvider
      environmentId={null}
      hostId={hostId}
      onOpenLocalFileLink={openLink}
      resolveMentionLink={() => null}
      threadId="thr_hostless"
      workspaceRootPath={undefined}
    >
      <Message content={content} />
    </ThreadTimelineNavigationProvider>
  );
}

describe("timeline file links in a hostless thread", () => {
  it("links existing inline-code and bare paths on the server's machine and opens them there", async () => {
    const { pathsExist, wrapper } = createMarkdownLocalFileHostTestWrapper(
      (path) => path !== "/tmp/missing.md",
    );
    const openFilePreview = vi.fn(() => true);
    render(
      <HostlessThread
        content={`Report: ${REPORT}. Log in \`/tmp/run.log:4\`, not /tmp/missing.md.`}
        openFilePreview={openFilePreview}
      />,
      { wrapper },
    );

    const bare = await screen.findByRole("link", { name: REPORT });
    const code = await screen.findByRole("link", { name: "/tmp/run.log:4" });
    expect(screen.queryByRole("link", { name: "/tmp/missing.md" })).toBeNull();
    expect(pathsExist).toHaveBeenCalledOnce();
    expect(pathsExist.mock.calls[0]![0]).toMatchObject({ hostId: "host_m4" });

    fireEvent.click(bare);
    fireEvent.click(code);
    expect(openFilePreview.mock.calls).toEqual([
      [
        {
          target: { kind: "host", hostId: "host_m4", path: REPORT },
          location: null,
        },
      ],
      [
        {
          target: { kind: "host", hostId: "host_m4", path: "/tmp/run.log" },
          location: { kind: "range", startLine: 4, endLine: 4 },
        },
      ],
    ]);
  });
});
