// @vitest-environment jsdom

import { TestQueryClientProvider } from "@/test/queryClientTestHarness";
import { useEffect } from "react";
import { ThreadTimelineNavigationProvider } from "@/components/thread/timeline/ThreadTimelineNavigationContext";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { messageDirectivePicksAtom } from "@/lib/plugin-choice-picks";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { PluginMessageDirectiveProps } from "@get-bb/plugin-sdk";
import { experimental_useAppPanel } from "@/lib/plugin-sdk-hooks";
import { AppNavigationHostProvider } from "@/lib/app-navigation-host";
import { MarkdownPreview } from "./markdown-preview";
import {
  buildMessageDirectiveRegistry,
  MESSAGE_DIRECTIVE_MOUNT_LIMIT,
  MessageDirectiveRegistryProvider,
} from "./markdown-message-directives";
import {
  resetAllCrashedPluginSlotsForTest,
  resetCrashedPluginSlots,
} from "@/components/plugin/PluginSlotMount";
import type { PluginMessageDirectiveSlot } from "@/lib/plugin-slots";
import { ConversationMessageContent } from "@/components/thread/timeline/ConversationMessageContent";
import { MemoryRouter } from "react-router-dom";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { ThreadTimelineRows } from "@/components/thread/timeline/ThreadTimelineRows";
import {
  conversationRow,
  delegationRow,
} from "@/test/fixtures/thread-timeline-rows";
import {
  markPluginFrontendBootStarted,
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
  type PluginRegistrationSet,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet as emptyRegistrationSet } from "@/test/fixtures/plugins";

const SETTLED_BOOT = {
  bbPluginIds: new Set<string>(),
  settledOnce: true,
};
const LITERAL_OPTIONS = {
  unclaimed: "literal",
  picks: {},
  boot: SETTLED_BOOT,
} as const;
const HOLD_OPTIONS = {
  unclaimed: "hold",
  picks: {},
  boot: SETTLED_BOOT,
} as const;

function InlineVis(props: PluginMessageDirectiveProps) {
  return (
    <div
      data-testid="inline-vis"
      data-file={props.attributes.file ?? ""}
      data-source={props.source}
      data-message-id={props.message.id}
      data-thread-id={props.message.threadId}
      data-turn-id={props.message.turnId ?? ""}
      data-project-id={props.message.projectId ?? ""}
      data-can-open-workspace-file={String(props.openWorkspaceFile !== null)}
    >
      vis:{props.attributes.file}
    </div>
  );
}

function CrashVis(_props: PluginMessageDirectiveProps): never {
  throw new Error("directive boom");
}

function WorkspaceFileVis(props: PluginMessageDirectiveProps) {
  if (props.openWorkspaceFile === null) {
    return <span>workspace opener unavailable</span>;
  }
  return (
    <button
      type="button"
      onClick={() => props.openWorkspaceFile?.(props.attributes.file ?? "")}
    >
      Open workspace file
    </button>
  );
}

function ThreadPanelVis(_props: PluginMessageDirectiveProps) {
  const panel = experimental_useAppPanel();
  return (
    <button
      type="button"
      onClick={() =>
        panel.openTab({
          tab: {
            id: "document",
            context: { kind: "thread" },
            availability: "action",
          },
          title: "Plan",
          params: { path: "plan.md" },
        })
      }
    >
      Open thread panel
    </button>
  );
}

function slot(
  overrides: Partial<PluginMessageDirectiveSlot> &
    Pick<PluginMessageDirectiveSlot, "id" | "pluginId" | "component">,
): PluginMessageDirectiveSlot {
  return {
    generation: 1,
    ...overrides,
  };
}

const MESSAGE = {
  id: "msg_1",
  threadId: "thr_1",
  turnId: "turn_1",
  projectId: "proj_1",
} as const;

afterEach(() => {
  cleanup();
  resetAllCrashedPluginSlotsForTest();
  resetPluginSlotStoreForTest();
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("MarkdownPreview message directives", () => {
  it("mounts a recognized leaf directive with attributes, source, and message", () => {
    const registry = buildMessageDirectiveRegistry(
      [slot({ id: "inline-vis", pluginId: "demo", component: InlineVis })],
      LITERAL_OPTIONS,
    );
    render(
      <MarkdownPreview
        content={'Intro\n\n::inline-vis{file="demo.html"}\n\nOutro'}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
      { wrapper: TestQueryClientProvider },
    );

    const mount = screen.getByTestId("inline-vis");
    expect(mount.getAttribute("data-file")).toBe("demo.html");
    expect(mount.getAttribute("data-source")).toBe(
      '::inline-vis{file="demo.html"}',
    );
    expect(mount.getAttribute("data-message-id")).toBe("msg_1");
    expect(mount.getAttribute("data-thread-id")).toBe("thr_1");
    expect(mount.getAttribute("data-turn-id")).toBe("turn_1");
    expect(mount.getAttribute("data-project-id")).toBe("proj_1");
    expect(screen.getByText("Intro")).toBeTruthy();
    expect(screen.getByText("Outro")).toBeTruthy();
  });

  it("keeps directives in fenced code and inline code literal", () => {
    const registry = buildMessageDirectiveRegistry(
      [slot({ id: "inline-vis", pluginId: "demo", component: InlineVis })],
      LITERAL_OPTIONS,
    );
    render(
      <MarkdownPreview
        content={[
          'Inline `::inline-vis{file="x.html"}` stays code.',
          "",
          "```",
          '::inline-vis{file="y.html"}',
          "```",
        ].join("\n")}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
      { wrapper: TestQueryClientProvider },
    );

    expect(screen.queryByTestId("inline-vis")).toBeNull();
    expect(screen.getByText('::inline-vis{file="x.html"}')).toBeTruthy();
    expect(screen.getByText('::inline-vis{file="y.html"}')).toBeTruthy();
  });

  it("renders unknown and incomplete directives as exact source text", () => {
    const registry = buildMessageDirectiveRegistry(
      [slot({ id: "inline-vis", pluginId: "demo", component: InlineVis })],
      LITERAL_OPTIONS,
    );
    render(
      <MarkdownPreview
        content={[
          '::not-registered{a="1"}',
          "",
          '::inline-vis{file="still-streaming',
        ].join("\n")}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
      { wrapper: TestQueryClientProvider },
    );

    expect(screen.queryByTestId("inline-vis")).toBeNull();
    expect(screen.getByText('::not-registered{a="1"}')).toBeTruthy();
    expect(screen.getByText('::inline-vis{file="still-streaming')).toBeTruthy();
  });

  it("mounts a leaf directive glued to trailing prose on the same line", () => {
    const registry = buildMessageDirectiveRegistry(
      [slot({ id: "inline-vis", pluginId: "demo", component: InlineVis })],
      LITERAL_OPTIONS,
    );
    render(
      <MarkdownPreview
        content={'::inline-vis{file="demo.html"}Next I will load the thread.'}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
      { wrapper: TestQueryClientProvider },
    );

    const mount = screen.getByTestId("inline-vis");
    expect(mount.getAttribute("data-file")).toBe("demo.html");
    expect(mount.getAttribute("data-source")).toBe(
      '::inline-vis{file="demo.html"}',
    );
    expect(screen.getByText("Next I will load the thread.")).toBeTruthy();
  });

  it("mounts a glued directive with a space and preserves trailing formatting", () => {
    const registry = buildMessageDirectiveRegistry(
      [slot({ id: "inline-vis", pluginId: "demo", component: InlineVis })],
      LITERAL_OPTIONS,
    );
    const { container } = render(
      <MarkdownPreview
        content={'::inline-vis{file="demo.html"} Next **bold** tail'}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
      { wrapper: TestQueryClientProvider },
    );

    expect(screen.getByTestId("inline-vis")).toBeTruthy();
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    expect(container.textContent).toContain("Next");
    expect(container.textContent).toContain("tail");
  });

  it("leaves glued unknown and incomplete directives literal", () => {
    const registry = buildMessageDirectiveRegistry(
      [slot({ id: "inline-vis", pluginId: "demo", component: InlineVis })],
      LITERAL_OPTIONS,
    );
    render(
      <MarkdownPreview
        content={[
          '::not-registered{a="1"}trailing',
          "",
          '::inline-vis{file="still-streaming',
          "",
          "::inline-vis is the directive name",
        ].join("\n")}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
      { wrapper: TestQueryClientProvider },
    );

    expect(screen.queryByTestId("inline-vis")).toBeNull();
    expect(screen.getByText('::not-registered{a="1"}trailing')).toBeTruthy();
    expect(screen.getByText("::inline-vis is the directive name")).toBeTruthy();
  });

  it.each([
    String.raw`\::inline-vis{file="demo.html"}Next`,
    '&#58;:inline-vis{file="demo.html"}Next',
    String.raw`::inline-vis\{file="demo.html"\}Next`,
    'Prefix ::inline-vis{file="demo.html"}Next',
    '::inline-vis{file="demo.html"\n}Next',
    '`::inline-vis{file="demo.html"}Next`',
    '```text\n::inline-vis{file="demo.html"}Next\n```',
  ])("keeps literal directive syntax inactive: %s", (content) => {
    const registry = buildMessageDirectiveRegistry(
      [slot({ id: "inline-vis", pluginId: "demo", component: InlineVis })],
      LITERAL_OPTIONS,
    );
    render(
      <MarkdownPreview
        content={content}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
      { wrapper: TestQueryClientProvider },
    );
    expect(screen.queryByTestId("inline-vis")).toBeNull();
  });

  it.each([
    ['file="my*report*.html"', "my*report*.html"],
    ['file="my`report`.html"', "my`report`.html"],
    [String.raw`file="C:\temp\new.html"`, String.raw`C:\temp\new.html`],
    ['file="my&#34;report}.html"', 'my"report}.html'],
    ["file='my report.html'", "my report.html"],
  ])("preserves directive attributes and source: %s", (body, file) => {
    const registry = buildMessageDirectiveRegistry(
      [slot({ id: "inline-vis", pluginId: "demo", component: InlineVis })],
      LITERAL_OPTIONS,
    );
    const source = `::inline-vis[label]{${body}}`;
    render(
      <MarkdownPreview
        content={`${source} Next **bold** [link](https://example.com)`}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
      { wrapper: TestQueryClientProvider },
    );
    const mount = screen.getByTestId("inline-vis");
    expect(mount.getAttribute("data-file")).toBe(file);
    expect(mount.getAttribute("data-source")).toBe(source);
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    expect(
      screen.getByRole("link", { name: "link" }).getAttribute("href"),
    ).toBe("https://example.com");
  });

  it.each([
    '> ::inline-vis{file="demo.html"}Next **bold**\n> Continued',
    '- ::inline-vis{file="demo.html"}Next **bold**\n  Continued',
  ])("preserves surrounding block structure: %s", (content) => {
    const registry = buildMessageDirectiveRegistry(
      [slot({ id: "inline-vis", pluginId: "demo", component: InlineVis })],
      LITERAL_OPTIONS,
    );
    render(
      <MarkdownPreview
        content={content}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
      { wrapper: TestQueryClientProvider },
    );
    expect(screen.getByTestId("inline-vis").getAttribute("data-file")).toBe(
      "demo.html",
    );
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    expect(screen.getByText(/Continued/)).toBeTruthy();
  });

  it("renders incidental prose colons literally without dropping text", () => {
    const registry = buildMessageDirectiveRegistry(
      [slot({ id: "inline-vis", pluginId: "demo", component: InlineVis })],
      LITERAL_OPTIONS,
    );
    const sentence =
      "Watchdog runs every 30 min UTC, next run 13:30. It checks a:b and :D too.";
    const { container } = render(
      <MarkdownPreview
        content={sentence}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
      { wrapper: TestQueryClientProvider },
    );

    const paragraphs = container.querySelectorAll("p");
    expect(paragraphs).toHaveLength(1);
    expect(paragraphs[0]?.textContent).toBe(sentence);
    expect(paragraphs[0]?.querySelector("div")).toBeNull();
    expect(screen.queryByTestId("inline-vis")).toBeNull();
  });

  it("keeps clock times intact and leaves the prose as a single text node", () => {
    const registry = buildMessageDirectiveRegistry(
      [slot({ id: "inline-vis", pluginId: "demo", component: InlineVis })],
      LITERAL_OPTIONS,
    );
    const sentence = "Meeting at 9:30 and 10:45 today.";
    const { container } = render(
      <MarkdownPreview
        content={sentence}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
      { wrapper: TestQueryClientProvider },
    );

    const paragraph = container.querySelector("p");
    expect(paragraph?.textContent).toBe(sentence);
    expect(paragraph?.childNodes).toHaveLength(1);
    expect(paragraph?.childNodes[0]?.nodeType).toBe(Node.TEXT_NODE);
  });

  it("leaves container directives on the default rendering path", () => {
    const registry = buildMessageDirectiveRegistry(
      [slot({ id: "inline-vis", pluginId: "demo", component: InlineVis })],
      LITERAL_OPTIONS,
    );
    render(
      <MarkdownPreview
        content={
          ':::note\nhello **world**\n\n::inline-vis{file="demo.html"}\n:::'
        }
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
      { wrapper: TestQueryClientProvider },
    );

    expect(screen.getByText("world").tagName).toBe("STRONG");
    expect(screen.getByTestId("inline-vis").getAttribute("data-file")).toBe(
      "demo.html",
    );
  });

  it("falls back to original directive text when the plugin component crashes", () => {
    const registry = buildMessageDirectiveRegistry(
      [slot({ id: "inline-vis", pluginId: "demo", component: CrashVis })],
      LITERAL_OPTIONS,
    );
    render(
      <MarkdownPreview
        content={'::inline-vis{file="boom.html"}'}
        messageDirectives={{
          registry,
          message: MESSAGE,
          openWorkspaceFile: null,
        }}
      />,
      { wrapper: TestQueryClientProvider },
    );

    expect(screen.getByText('::inline-vis{file="boom.html"}')).toBeTruthy();
    expect(screen.queryByText(/plugin demo crashed/i)).toBeNull();
    resetCrashedPluginSlots("demo");
  });

  it("does not activate directives without the messageDirectives prop", () => {
    render(<MarkdownPreview content={'::inline-vis{file="demo.html"}'} />, {
      wrapper: TestQueryClientProvider,
    });
    expect(screen.queryByTestId("inline-vis")).toBeNull();
    expect(screen.getByText(/::inline-vis/)).toBeTruthy();
  });

  it("hands null turn and project ids to the directive without substituting a value", () => {
    const received: PluginMessageDirectiveProps["message"][] = [];
    function MessageCaptureVis(props: PluginMessageDirectiveProps) {
      received.push(props.message);
      return null;
    }
    const registry = buildMessageDirectiveRegistry(
      [
        slot({
          id: "inline-vis",
          pluginId: "demo",
          component: MessageCaptureVis,
        }),
      ],
      LITERAL_OPTIONS,
    );
    render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <MessageDirectiveRegistryProvider registry={registry}>
            <ConversationMessageContent
              role="assistant"
              attachments={null}
              id="msg_2"
              threadId="thr_2"
              turnId={null}
              showActions={false}
              text={'::inline-vis{file="demo.html"}'}
              timestamp={0}
            />
          </MessageDirectiveRegistryProvider>
        </RouteNavigationProvider>
      </MemoryRouter>,
      { wrapper: TestQueryClientProvider },
    );

    expect(received.at(-1)).toEqual({
      id: "msg_2",
      threadId: "thr_2",
      turnId: null,
      projectId: null,
    });
  });

  it.each([false, true])(
    "caps mounts in source order with glued first: %s",
    (gluedFirst) => {
      const lines: string[] = [];
      for (let i = 0; i < MESSAGE_DIRECTIVE_MOUNT_LIMIT + 2; i += 1) {
        lines.push(
          `::inline-vis{file="f${i}.html"}${gluedFirst && i === 0 ? "Next" : ""}`,
        );
      }
      const registry = buildMessageDirectiveRegistry(
        [slot({ id: "inline-vis", pluginId: "demo", component: InlineVis })],
        LITERAL_OPTIONS,
      );
      render(
        <MarkdownPreview
          content={lines.join("\n")}
          messageDirectives={{
            registry,
            message: MESSAGE,
            openWorkspaceFile: null,
          }}
        />,
        { wrapper: TestQueryClientProvider },
      );
      expect(screen.getAllByTestId("inline-vis")).toHaveLength(
        MESSAGE_DIRECTIVE_MOUNT_LIMIT,
      );
      expect(
        screen.getAllByTestId("inline-vis")[0]?.getAttribute("data-file"),
      ).toBe("f0.html");
      expect(
        screen.getByText(
          `::inline-vis{file="f${MESSAGE_DIRECTIVE_MOUNT_LIMIT}.html"}`,
        ),
      ).toBeTruthy();
    },
  );

  it("keeps a completed directive mounted while later assistant text streams", () => {
    let mountCount = 0;
    function StatefulVis(props: PluginMessageDirectiveProps) {
      useEffect(() => {
        mountCount += 1;
      }, []);
      return <div data-testid="stateful-vis">{props.attributes.file}</div>;
    }

    const registry = buildMessageDirectiveRegistry(
      [slot({ id: "inline-vis", pluginId: "demo", component: StatefulVis })],
      LITERAL_OPTIONS,
    );
    const messageDirectives = {
      registry,
      message: MESSAGE,
      openWorkspaceFile: null,
    };
    const view = render(
      <MarkdownPreview
        content={'::inline-vis{file="demo.html"}'}
        messageDirectives={messageDirectives}
      />,
      { wrapper: TestQueryClientProvider },
    );

    expect(screen.getByTestId("stateful-vis")).toBeTruthy();
    expect(mountCount).toBe(1);

    view.rerender(
      <MarkdownPreview
        content={'::inline-vis{file="demo.html"}\n\nLater streamed prose.'}
        messageDirectives={messageDirectives}
      />,
    );

    expect(screen.getByTestId("stateful-vis")).toBeTruthy();
    expect(screen.getByText("Later streamed prose.")).toBeTruthy();
    expect(mountCount).toBe(1);
  });
});

describe("ConversationMessageContent assistant directives", () => {
  it("activates directives for assistant messages when registry context is set", () => {
    const registry = buildMessageDirectiveRegistry(
      [slot({ id: "inline-vis", pluginId: "demo", component: InlineVis })],
      LITERAL_OPTIONS,
    );
    render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <MessageDirectiveRegistryProvider registry={registry}>
            <ConversationMessageContent
              role="assistant"
              attachments={null}
              id="msg_a"
              threadId="thr_a"
              turnId="turn_a"
              showActions={false}
              text={'::inline-vis{file="a.html"}'}
              timestamp={0}
              projectId="proj_a"
            />
          </MessageDirectiveRegistryProvider>
        </RouteNavigationProvider>
      </MemoryRouter>,
      { wrapper: TestQueryClientProvider },
    );
    expect(screen.getByTestId("inline-vis").getAttribute("data-file")).toBe(
      "a.html",
    );
    expect(
      screen.getByTestId("inline-vis").getAttribute("data-project-id"),
    ).toBe("proj_a");
    expect(
      screen
        .getByTestId("inline-vis")
        .getAttribute("data-can-open-workspace-file"),
    ).toBe("false");
  });

  it("opens a contained directive file through the timeline sidebar handler", () => {
    const onOpenLocalFileLink = vi.fn(() => true);
    const registry = buildMessageDirectiveRegistry(
      [
        slot({
          id: "inline-vis",
          pluginId: "demo",
          component: WorkspaceFileVis,
        }),
      ],
      LITERAL_OPTIONS,
    );
    render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <ThreadTimelineNavigationProvider
            environmentId={null}
            onOpenLocalFileLink={onOpenLocalFileLink}
            resolveMentionLink={() => null}
            threadId="thr_a"
            workspaceRootPath="/workspace/project"
          >
            <MessageDirectiveRegistryProvider registry={registry}>
              <ConversationMessageContent
                role="assistant"
                attachments={null}
                id="msg_a"
                threadId="thr_a"
                turnId="turn_a"
                showActions={false}
                text={'::inline-vis{file="charts/demo.html"}'}
                timestamp={0}
                projectId="proj_a"
              />
            </MessageDirectiveRegistryProvider>
          </ThreadTimelineNavigationProvider>
        </RouteNavigationProvider>
      </MemoryRouter>,
      { wrapper: TestQueryClientProvider },
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Open workspace file" }),
    );
    expect(onOpenLocalFileLink).toHaveBeenCalledWith({
      lineRange: null,
      openTargetId: null,
      path: "/workspace/project/charts/demo.html",
    });
  });

  it("scopes directive thread-panel actions to the registering plugin", () => {
    const panel = {
      openTab: vi.fn(() => true),
      toggleTab: vi.fn(() => true),
      close: vi.fn(() => true),
    };
    const registry = buildMessageDirectiveRegistry(
      [
        slot({
          id: "inline-vis",
          pluginId: "demo",
          component: ThreadPanelVis,
        }),
      ],
      LITERAL_OPTIONS,
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <RouteNavigationProvider>
            <AppNavigationHostProvider capabilities={{ panel }}>
              <MessageDirectiveRegistryProvider registry={registry}>
                <ConversationMessageContent
                  role="assistant"
                  attachments={null}
                  id="msg_a"
                  threadId="thr_a"
                  turnId="turn_a"
                  showActions={false}
                  text={'::inline-vis{file="plan.md"}'}
                  timestamp={0}
                  projectId="proj_a"
                />
              </MessageDirectiveRegistryProvider>
            </AppNavigationHostProvider>
          </RouteNavigationProvider>
        </MemoryRouter>
      </QueryClientProvider>,
      { wrapper: TestQueryClientProvider },
    );

    fireEvent.click(screen.getByRole("button", { name: "Open thread panel" }));
    expect(panel.openTab).toHaveBeenCalledWith({
      tab: { ownerId: "plugin-thread:demo", tabId: "document" },
      availability: "action",
      params: { path: "plan.md" },
      title: "Plan",
    });
  });

  it("rejects directive workspace paths that escape the worktree", () => {
    const onOpenLocalFileLink = vi.fn(() => true);
    const registry = buildMessageDirectiveRegistry(
      [
        slot({
          id: "inline-vis",
          pluginId: "demo",
          component: WorkspaceFileVis,
        }),
      ],
      LITERAL_OPTIONS,
    );
    render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <ThreadTimelineNavigationProvider
            environmentId={null}
            onOpenLocalFileLink={onOpenLocalFileLink}
            resolveMentionLink={() => null}
            threadId="thr_a"
            workspaceRootPath="/workspace/project"
          >
            <MessageDirectiveRegistryProvider registry={registry}>
              <ConversationMessageContent
                role="assistant"
                attachments={null}
                id="msg_a"
                threadId="thr_a"
                turnId="turn_a"
                showActions={false}
                text={'::inline-vis{file="../secret.html"}'}
                timestamp={0}
              />
            </MessageDirectiveRegistryProvider>
          </ThreadTimelineNavigationProvider>
        </RouteNavigationProvider>
      </MemoryRouter>,
      { wrapper: TestQueryClientProvider },
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Open workspace file" }),
    );
    expect(onOpenLocalFileLink).not.toHaveBeenCalled();
  });

  it("does not activate directives on user messages even with registry context", () => {
    const registry = buildMessageDirectiveRegistry(
      [slot({ id: "inline-vis", pluginId: "demo", component: InlineVis })],
      LITERAL_OPTIONS,
    );
    render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <MessageDirectiveRegistryProvider registry={registry}>
            <ConversationMessageContent
              role="user"
              attachments={null}
              originKind={null}
              initiator="user"
              mentions={[]}
              senderThreadId={null}
              senderThreadTitle={null}
              senderIsPluginSideChat={false}
              systemMessageKind="unlabeled"
              systemMessageSubject={null}
              text={'::inline-vis{file="user.html"}'}
              timestamp={0}
              turnRequest={{ kind: "message", status: "accepted" }}
              projectId="proj_a"
            />
          </MessageDirectiveRegistryProvider>
        </RouteNavigationProvider>
      </MemoryRouter>,
      { wrapper: TestQueryClientProvider },
    );
    expect(screen.queryByTestId("inline-vis")).toBeNull();
    expect(screen.getByText(/::inline-vis/)).toBeTruthy();
  });
});

describe("ThreadTimelineRows message directive subscription", () => {
  it("mounts directives in assistant and delegation output from the slot store", () => {
    setPluginSlotRegistrations(
      "demo",
      emptyRegistrationSet({
        messageDirectives: [{ id: "inline-vis", component: InlineVis }],
      }),
    );

    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ThreadTimelineRows
            initialExpanded={new Set(["del_1"])}
            threadId="thr_main"
            projectId="proj_main"
            timelineRows={[
              conversationRow({
                id: "asst_1",
                role: "assistant",
                text: '::inline-vis{file="top.html"}',
                threadId: "thr_main",
                turnId: "turn_top",
              }),
              delegationRow({
                id: "del_1",
                status: "pending",
                durationMs: null,
                output: '::inline-vis{file="nested.html"}',
                threadId: "thr_main",
                turnId: "turn_del",
                childRows: [],
              }),
            ]}
            threadRuntimeDisplayStatus="active"
          />
        </MemoryRouter>
      </QueryClientProvider>,
      { wrapper: TestQueryClientProvider },
    );

    const mounts = screen.getAllByTestId("inline-vis");
    expect(mounts).toHaveLength(2);
    const files = mounts.map((node) => node.getAttribute("data-file")).sort();
    expect(files).toEqual(["nested.html", "top.html"]);
    expect(mounts[0]?.getAttribute("data-project-id")).toBe("proj_main");
  });

  describe.each([
    ["its own line", 'Intro\n\n::inline-vis{file="late.html"}\n\nOutro'],
    ["inside a paragraph", 'Intro\n::inline-vis{file="late.html"}\nOutro'],
  ])("a directive on %s whose plugin is still loading", (_, text) => {
    function renderRow() {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <ThreadTimelineRows
              threadId="thr_main"
              projectId="proj_main"
              timelineRows={[
                conversationRow({
                  id: "asst_1",
                  role: "assistant",
                  text,
                  threadId: "thr_main",
                }),
              ]}
              threadRuntimeDisplayStatus="idle"
            />
          </MemoryRouter>
        </QueryClientProvider>,
        { wrapper: TestQueryClientProvider },
      );
    }

    beforeEach(() => {
      resetPluginFrontendBootStateForTest();
      markPluginFrontendBootStarted();
    });

    afterEach(() => resetPluginFrontendBootStateForTest());

    it("is held without its source text, then mounts when the plugin registers", () => {
      renderRow();
      expect(screen.getByText(/Intro/)).toBeTruthy();
      expect(screen.queryByText(/::inline-vis/)).toBeNull();

      act(() => {
        setPluginSlotRegistrations(
          "demo",
          emptyRegistrationSet({
            messageDirectives: [{ id: "inline-vis", component: InlineVis }],
          }),
        );
      });

      expect(screen.getByTestId("inline-vis").getAttribute("data-file")).toBe(
        "late.html",
      );
      expect(screen.queryByText(/::inline-vis/)).toBeNull();
    });

    it("shows its source once every plugin settles without claiming it", () => {
      renderRow();
      expect(screen.queryByText(/::inline-vis/)).toBeNull();

      act(() => {
        markPluginFrontendsSettled();
      });

      expect(screen.getByText(/::inline-vis\{file="late.html"\}/)).toBeTruthy();
    });
  });

  it.each(["", "Next"])(
    "renders a directive several plugins claim as text with a plugin picker, and a pick renders that plugin: %s",
    (tail) => {
      setPluginSlotRegistrations(
        "alpha",
        emptyRegistrationSet({
          messageDirectives: [{ id: "inline-vis", component: InlineVis }],
        }),
      );
      setPluginSlotRegistrations(
        "zeta",
        emptyRegistrationSet({
          messageDirectives: [{ id: "inline-vis", component: InlineVis }],
        }),
      );

      render(
        <MemoryRouter>
          <ThreadTimelineRows
            threadId="thr_main"
            projectId="proj_main"
            timelineRows={[
              conversationRow({
                id: "asst_1",
                role: "assistant",
                text: `::inline-vis{file="collide.html"}${tail}`,
                threadId: "thr_main",
              }),
            ]}
            threadRuntimeDisplayStatus="idle"
          />
        </MemoryRouter>,
        { wrapper: TestQueryClientProvider },
      );

      expect(screen.queryByTestId("inline-vis")).toBeNull();
      expect(
        screen.getByText('::inline-vis{file="collide.html"}'),
      ).toBeTruthy();
      if (tail !== "") expect(screen.getByText(tail)).toBeTruthy();
      onTestFinished(() => {
        getDefaultStore().set(messageDirectivePicksAtom, {});
      });
      fireEvent.pointerDown(
        screen.getByRole("button", {
          name: "Choose a plugin to show ::inline-vis",
        }),
        { button: 0 },
      );
      const menu = screen.getByRole("menu");
      expect(
        within(menu)
          .getAllByRole("menuitem")
          .map((item) => item.textContent),
      ).toEqual(["alpha", "zeta", "Settings…"]);
      fireEvent.click(within(menu).getByRole("menuitem", { name: "zeta" }));

      expect(getDefaultStore().get(messageDirectivePicksAtom)).toEqual({
        "inline-vis": "zeta/inline-vis",
      });
      expect(screen.getByTestId("inline-vis")).toBeTruthy();
      expect(
        screen.queryByRole("button", {
          name: "Choose a plugin to show ::inline-vis",
        }),
      ).toBeNull();
    },
  );
});
