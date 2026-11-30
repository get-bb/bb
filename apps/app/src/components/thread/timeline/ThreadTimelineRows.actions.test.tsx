// @vitest-environment jsdom
import { UNAVAILABLE_APP_PANEL_CONTROLLER } from "@/lib/app-fixed-tab-navigation";

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppNavigationHostProvider } from "@/lib/app-navigation-host";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactElement,
} from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { COMPACT_VIEWPORT_QUERY } from "@bb/shared-ui/hooks/use-compact-viewport";
import { POINTER_COARSE_QUERY } from "@bb/shared-ui/hooks/use-pointer-coarse";
import type {
  ExperimentalMessageActionItemInput,
  ExperimentalMessageActionSelectionInput,
  PluginMessageActionRegistration,
} from "@get-bb/plugin-sdk";
import {
  conversationRow,
  delegationRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
  type PluginRegistrationSet,
} from "@/lib/plugin-slots";
import { ThreadTimelineRows as TimelineRowsUnderTest } from "./ThreadTimelineRows";
import { ForkableProviderCatalog } from "@/test/fixtures/forkable-providers";
import { toExperimentalThread } from "@/lib/thread-state";
import type { ExperimentalThread } from "@get-bb/plugin-sdk";
import { collectMessageActionRegistration } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { collectThreadChatMessageActions } from "@/lib/plugin-message-actions";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import { sdk } from "@/lib/sdk";
import { PluginActionContextProvider } from "@/lib/plugin-action-context-provider";
import { createDeferredPromise } from "@bb/test-helpers";
import type { ThreadResponse } from "@bb/server-contract";
import {
  PluginComposerHostProvider,
  type PluginComposerHost,
} from "@/components/plugin/plugin-composer-host";
import { emptyPromptDraftState, type PromptDraftState } from "@bb/client-core";

function testComposer(threadId = "thread-1") {
  let draft: PromptDraftState = emptyPromptDraftState();
  const focus = vi.fn();
  const host: PluginComposerHost = {
    scope: {
      kind: "thread",
      threadId,
      projectId: "proj_test",
      environmentId: null,
    },
    textEffectKey: `test-composer:${threadId}`,
    getCurrent: () => draft,
    subscribeDraft: () => () => {},
    setDraft: (next) => {
      draft = next;
    },
    focus,
  };
  return { host, focus, draft: () => draft };
}

const testThreads = new Map<string, ExperimentalThread>();

function testThread(id: string): ExperimentalThread {
  const existing = testThreads.get(id);
  if (existing !== undefined) return existing;
  const thread = toExperimentalThread(makeThreadResponse({ id }));
  testThreads.set(id, thread);
  return thread;
}

function ThreadTimelineRows({
  forkable = false,
  ...props
}: ComponentProps<typeof TimelineRowsUnderTest> & { forkable?: boolean }) {
  const thread = testThread(
    props.threadId ?? props.timelineRows[0]?.threadId ?? "thread-1",
  );
  return (
    <>
      {forkable ? (
        <ForkableProviderCatalog providerId={thread.providerId} />
      ) : null}
      <TimelineRowsUnderTest thread={thread} {...props} />
    </>
  );
}

function quoted(text: string): string {
  return `${text
    .split("\n")
    .map((line) => (line.length > 0 ? `> ${line}` : ">"))
    .join("\n")}\n`;
}

function messageActionRegistrationSet(
  messageActions: readonly PluginMessageActionRegistration<unknown>[],
): PluginRegistrationSet {
  return makePluginRegistrationSet({
    messageActions: messageActions.map((action) =>
      collectMessageActionRegistration("slots.messageAction", action),
    ),
  });
}

const toMarkup = (ui: ReactElement) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
const renderWithRouter = (
  ui: ReactElement,
  initialEntries: ComponentProps<typeof MemoryRouter>["initialEntries"] = ["/"],
) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={initialEntries}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );

function selectMessageMenuItem(name: string) {
  fireEvent.pointerDown(
    screen.getByRole("button", { name: "Message actions" }),
  );
  fireEvent.click(screen.getByRole("menuitem", { name }));
}

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location">{location.pathname}</span>;
}

function SameThreadSearchNavigationHarness() {
  const navigate = useNavigate();
  return (
    <>
      <button
        type="button"
        onClick={() =>
          void navigate("/thread", {
            state: { searchMessageSeq: 12, searchThreadId: "thr_main" },
          })
        }
      >
        Open search match
      </button>
      <ThreadTimelineRows
        initialExpanded={new Set(["turn_with_match"])}
        threadId="thr_main"
        timelineRows={[
          turnRow({
            id: "turn_with_match",
            sourceSeqStart: 10,
            sourceSeqEnd: 20,
            children: [
              conversationRow({
                id: "nested_match",
                role: "assistant",
                text: "Nested answer containing the search result.",
                sourceSeqStart: 12,
                sourceSeqEnd: 12,
                threadId: "thr_main",
              }),
            ],
            threadId: "thr_main",
          }),
        ]}
        threadRuntimeDisplayStatus="idle"
      />
    </>
  );
}

function EditActionAvailabilityHarness({
  onEditMessage,
}: {
  onEditMessage: NonNullable<
    ComponentProps<typeof ThreadTimelineRows>["onEditMessage"]
  >;
}) {
  const [rows] = useState(() => [
    conversationRow({
      id: "earlier_user_message",
      role: "user",
      text: "An earlier request.",
      sourceSeqStart: 3,
    }),
    conversationRow({
      id: "latest_user_message",
      role: "user",
      text: "The latest request.",
      sourceSeqStart: 7,
    }),
  ]);
  return (
    <ThreadTimelineRows
      timelineRows={rows}
      onEditMessage={onEditMessage}
      threadRuntimeDisplayStatus="active"
    />
  );
}

function SearchOlderRowsHarness({
  onLoadOlderRows,
}: {
  onLoadOlderRows: () => Promise<void> | void;
}) {
  const [loadedOlderRows, setLoadedOlderRows] = useState(false);
  const rows = loadedOlderRows
    ? [
        conversationRow({
          id: "older_match",
          role: "assistant",
          text: "Older answer containing the search result.",
          sourceSeqStart: 12,
          sourceSeqEnd: 12,
          threadId: "thr_main",
        }),
        conversationRow({
          id: "latest_message",
          role: "assistant",
          text: "Latest answer.",
          sourceSeqStart: 30,
          sourceSeqEnd: 30,
          threadId: "thr_main",
        }),
      ]
    : [
        conversationRow({
          id: "latest_message",
          role: "assistant",
          text: "Latest answer.",
          sourceSeqStart: 30,
          sourceSeqEnd: 30,
          threadId: "thr_main",
        }),
      ];

  return (
    <ThreadTimelineRows
      threadId="thr_main"
      timelineRows={rows}
      hasOlderTimelineRows={!loadedOlderRows}
      isLoadingOlderTimelineRows={false}
      onLoadOlderRows={async () => {
        await onLoadOlderRows();
        setLoadedOlderRows(true);
      }}
      threadRuntimeDisplayStatus="idle"
    />
  );
}

function SearchOlderRowsFailedLoadHarness({
  onLoadOlderRows,
}: {
  onLoadOlderRows: () => void;
}) {
  const [isLoadingOlderRows, setIsLoadingOlderRows] = useState(false);

  return (
    <>
      <span data-testid="older-load-state">
        {isLoadingOlderRows ? "loading" : "idle"}
      </span>
      <ThreadTimelineRows
        threadId="thr_main"
        timelineRows={[
          conversationRow({
            id: "latest_message",
            role: "assistant",
            text: "Latest answer.",
            sourceSeqStart: 30,
            sourceSeqEnd: 30,
            threadId: "thr_main",
          }),
        ]}
        hasOlderTimelineRows
        isLoadingOlderTimelineRows={isLoadingOlderRows}
        onLoadOlderRows={() => {
          onLoadOlderRows();
          setIsLoadingOlderRows(true);
          return Promise.resolve().then(() => {
            setIsLoadingOlderRows(false);
            throw new Error("Older page failed");
          });
        }}
        threadRuntimeDisplayStatus="idle"
      />
    </>
  );
}

function mockWindowSelection({ node, text }: { node: Node; text: string }) {
  const rect = new DOMRect(10, 20, 30, 8);
  const range = {
    commonAncestorContainer: node,
    getBoundingClientRect: () => rect,
    getClientRects: () => ({
      length: 1,
      item: (index: number) => (index === 0 ? rect : null),
    }),
  } as unknown as Range;
  vi.spyOn(window, "getSelection").mockReturnValue({
    anchorNode: node,
    focusNode: node,
    getRangeAt: () => range,
    isCollapsed: false,
    rangeCount: 1,
    removeAllRanges: vi.fn(),
    toString: () => text,
  } as unknown as Selection);
}

function mockSelectionMenuMedia({
  isCompactViewport = false,
  isPointerCoarse = false,
}: {
  isCompactViewport?: boolean;
  isPointerCoarse?: boolean;
} = {}) {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches:
      (query === COMPACT_VIEWPORT_QUERY && isCompactViewport) ||
      (query === POINTER_COARSE_QUERY && isPointerCoarse),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  vi.restoreAllMocks();
});

describe("ThreadTimelineRows actions", () => {
  it("uses inline mobile candidates only for the last assistant message", () => {
    mockSelectionMenuMedia({ isCompactViewport: true, isPointerCoarse: true });
    const { container } = renderWithRouter(
      <PluginComposerHostProvider value={testComposer("thread-1").host}>
        <ThreadTimelineRows
          timelineRows={[
            conversationRow({
              id: "earlier_agent_message",
              role: "assistant",
              text: "An earlier answer.",
            }),
            conversationRow({
              id: "latest_agent_message",
              role: "assistant",
              text: "The latest answer.",
            }),
          ]}
          forkable
          threadRuntimeDisplayStatus="idle"
        />
      </PluginComposerHostProvider>,
    );

    const earlierMessage = container.querySelector(
      '[data-timeline-row-id="earlier_agent_message"]',
    );
    const latestMessage = container.querySelector(
      '[data-timeline-row-id="latest_agent_message"]',
    );

    expect(
      earlierMessage?.querySelector('[aria-label="Message actions"]'),
    ).not.toBeNull();
    expect(
      latestMessage?.querySelector('[aria-label="Message actions"]'),
    ).not.toBeNull();
    expect(
      earlierMessage?.querySelector('[aria-label="Copy message"]'),
    ).toBeNull();
    expect(
      latestMessage?.querySelector('[aria-label="Copy message"]'),
    ).not.toBeNull();
  });

  it("uses inline mobile candidates only for the last user message", () => {
    mockSelectionMenuMedia({ isCompactViewport: true, isPointerCoarse: true });
    const { container } = renderWithRouter(
      <PluginComposerHostProvider value={testComposer("thread-1").host}>
        <ThreadTimelineRows
          timelineRows={[
            conversationRow({
              id: "earlier_user_message",
              role: "user",
              text: "An earlier request.",
            }),
            conversationRow({
              id: "latest_user_message",
              role: "user",
              text: "The latest request.",
            }),
          ]}
          threadRuntimeDisplayStatus="idle"
        />
      </PluginComposerHostProvider>,
    );

    const earlierMessage = container.querySelector(
      '[data-timeline-row-id="earlier_user_message"]',
    );
    const latestMessage = container.querySelector(
      '[data-timeline-row-id="latest_user_message"]',
    );

    expect(
      earlierMessage?.querySelector('[aria-label="Message actions"]'),
    ).not.toBeNull();
    expect(
      latestMessage?.querySelector('[aria-label="Message actions"]'),
    ).not.toBeNull();
    expect(
      earlierMessage?.querySelector('[aria-label="Copy message"]'),
    ).toBeNull();
    expect(
      latestMessage?.querySelector('[aria-label="Copy message"]'),
    ).not.toBeNull();
  });

  it("keeps edit actions available while the thread is active", () => {
    const onEditMessage = vi.fn();
    renderWithRouter(
      <EditActionAvailabilityHarness onEditMessage={onEditMessage} />,
    );
    const editButtons = screen.getAllByRole("button", {
      name: "Edit message",
    });
    expect(editButtons).toHaveLength(2);
    fireEvent.click(editButtons[0]!);
    expect(onEditMessage).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: "earlier_user_message" }),
    );
  });

  it("does not offer edit for a steer request", () => {
    const markup = toMarkup(
      <ThreadTimelineRows
        timelineRows={[
          conversationRow({
            role: "user",
            text: "Change direction.",
            turnRequest: {
              isGrouped: false,
              kind: "steer",
              status: "accepted",
            },
          }),
        ]}
        onEditMessage={vi.fn()}
        threadRuntimeDisplayStatus="idle"
      />,
    );

    expect(markup).not.toContain('aria-label="Edit message"');
  });

  it("does not offer edit for one bubble in a grouped request", () => {
    const markup = toMarkup(
      <ThreadTimelineRows
        timelineRows={[
          conversationRow({
            role: "user",
            text: "One message in a group.",
            turnRequest: {
              isGrouped: true,
              kind: "message",
              status: "accepted",
            },
          }),
        ]}
        onEditMessage={vi.fn()}
        threadRuntimeDisplayStatus="idle"
      />,
    );

    expect(markup).not.toContain('aria-label="Edit message"');
  });

  it("offers edit for an attachment-only request without requiring add-to-chat", () => {
    const onEditMessage = vi.fn();
    renderWithRouter(
      <ThreadTimelineRows
        timelineRows={[
          conversationRow({
            role: "user",
            text: "",
            sourceSeqStart: 11,
            attachments: {
              webImages: 0,
              localImages: 1,
              localFiles: 1,
              imageUrls: [],
              localImagePaths: ["uploads/screenshot.png"],
              localFilePaths: ["uploads/pasted.txt"],
              localFileDetails: [
                {
                  path: "uploads/pasted.txt",
                  name: "Pasted text.txt",
                  sizeBytes: 3638577,
                },
              ],
            },
          }),
        ]}
        onEditMessage={onEditMessage}
        threadRuntimeDisplayStatus="idle"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit message" }));
    expect(onEditMessage).toHaveBeenCalledWith({
      messageId: expect.any(String),
      expectedRequestSequence: 11,
      input: [
        { type: "localImage", path: "uploads/screenshot.png" },
        {
          type: "localFile",
          path: "uploads/pasted.txt",
          name: "Pasted text.txt",
          sizeBytes: 3638577,
        },
      ],
    });
  });

  it("adds a copy action to a remote-image-only row", () => {
    const { container } = renderWithRouter(
      <PluginComposerHostProvider value={testComposer("thread-1").host}>
        <ThreadTimelineRows
          timelineRows={[
            conversationRow({
              id: "actionable_user_message",
              role: "user",
              text: "A request with actions.",
            }),
            conversationRow({
              id: "remote_image_only_message",
              role: "user",
              text: "",
              attachments: {
                webImages: 1,
                localImages: 0,
                localFiles: 0,
                imageUrls: ["https://example.com/remote.png"],
                localImagePaths: [],
                localFilePaths: [],
                localFileDetails: [],
              },
            }),
          ]}
          threadRuntimeDisplayStatus="idle"
        />
      </PluginComposerHostProvider>,
    );

    const actionableMessage = container.querySelector(
      '[data-timeline-row-id="actionable_user_message"]',
    );
    const remoteImageOnlyMessage = container.querySelector(
      '[data-timeline-row-id="remote_image_only_message"]',
    );
    expect(
      actionableMessage?.querySelector('[aria-label="Message actions"]'),
    ).not.toBeNull();
    expect(
      actionableMessage?.querySelector('[aria-label="Copy message"]'),
    ).not.toBeNull();
    expect(
      remoteImageOnlyMessage?.querySelector('[aria-label="Copy message"]'),
    ).not.toBeNull();
  });

  it("keeps the always-present menu on an attachment-only row", () => {
    const { container } = renderWithRouter(
      <ThreadTimelineRows
        timelineRows={[
          conversationRow({
            id: "copyable_user_message",
            role: "user",
            text: "A request that can be copied.",
          }),
          conversationRow({
            id: "local_attachment_only_message",
            role: "user",
            text: "",
            attachments: {
              webImages: 0,
              localImages: 0,
              localFiles: 1,
              imageUrls: [],
              localImagePaths: [],
              localFilePaths: ["uploads/spec.md"],
              localFileDetails: [],
            },
          }),
        ]}
        threadRuntimeDisplayStatus="idle"
      />,
    );

    const copyableMessage = container.querySelector(
      '[data-timeline-row-id="copyable_user_message"]',
    );
    const attachmentOnlyMessage = container.querySelector(
      '[data-timeline-row-id="local_attachment_only_message"]',
    );
    expect(
      copyableMessage?.querySelector('[aria-label="Message actions"]'),
    ).not.toBeNull();
    expect(
      copyableMessage?.querySelector('[aria-label="Copy message"]'),
    ).not.toBeNull();
    expect(
      attachmentOnlyMessage?.querySelector('[aria-label="Message actions"]'),
    ).not.toBeNull();
  });

  it("hides assistant message actions inside completed turn summaries", () => {
    const markup = toMarkup(
      <ThreadTimelineRows
        initialExpanded={new Set(["turn_completed"])}
        timelineRows={[
          turnRow({
            id: "turn_completed",
            status: "completed",
            durationMs: 1_000,
            children: [
              conversationRow({
                id: "agent_completed",
                role: "assistant",
                text: "Archived assistant response.",
              }),
            ],
          }),
        ]}
        threadRuntimeDisplayStatus="idle"
      />,
    );

    expect(markup).toContain("Worked for");
    expect(markup).toContain("Archived assistant response.");
    expect(markup).not.toContain('aria-label="Copy message"');
  });

  it("keeps assistant message actions visible inside pending turn rows", () => {
    const markup = toMarkup(
      <ThreadTimelineRows
        initialExpanded={new Set(["turn_pending"])}
        timelineRows={[
          turnRow({
            id: "turn_pending",
            status: "pending",
            durationMs: null,
            children: [
              conversationRow({
                id: "agent_pending",
                role: "assistant",
                text: "Streaming assistant response.",
              }),
            ],
          }),
        ]}
        threadRuntimeDisplayStatus="active"
      />,
    );

    expect(markup).toContain("Working");
    expect(markup).toContain("Streaming assistant response.");
    expect(markup).toContain('aria-label="Copy message"');
    expect(markup).toContain('aria-label="Message actions"');
    expect(markup).toContain("[@media(hover:none)]:opacity-100");
  });

  it("hides assistant message actions inside delegation rows", () => {
    const markup = toMarkup(
      <ThreadTimelineRows
        initialExpanded={new Set(["delegation_with_child_answer"])}
        timelineRows={[
          conversationRow({
            id: "top_level_agent",
            role: "assistant",
            text: "Top-level agent response.",
          }),
          delegationRow({
            id: "delegation_with_child_answer",
            status: "pending",
            durationMs: null,
            output: "Nested final answer.",
            childRows: [
              conversationRow({
                id: "nested_agent_progress",
                role: "assistant",
                text: "Nested subagent progress.",
              }),
            ],
          }),
        ]}
        threadRuntimeDisplayStatus="active"
      />,
    );

    expect(markup).toContain("Top-level agent response.");
    expect(markup).toContain("Nested subagent progress.");
    expect(markup).toContain("Nested final answer.");
    expect(markup.match(/aria-label="Copy message"/g)).toHaveLength(1);
  });

  it("passes agent message text to add-to-chat", () => {
    const composer = testComposer();
    renderWithRouter(
      <PluginComposerHostProvider value={composer.host}>
        <ThreadTimelineRows
          timelineRows={[
            conversationRow({
              role: "assistant",
              text: "Quote this agent response.",
            }),
          ]}
          threadRuntimeDisplayStatus="idle"
        />
      </PluginComposerHostProvider>,
    );

    selectMessageMenuItem("Add to chat");
    expect(composer.draft()).toEqual({
      text: "> Quote this agent response.\n",
      mentions: [],
      attachments: [],
    });
    expect(composer.focus).toHaveBeenCalledTimes(1);
  });

  it("passes agent message attachments to add-to-chat", () => {
    const composer = testComposer();
    renderWithRouter(
      <PluginComposerHostProvider value={composer.host}>
        <ThreadTimelineRows
          timelineRows={[
            conversationRow({
              role: "assistant",
              text: "Quote this agent response.",
              attachments: {
                webImages: 1,
                localImages: 1,
                localFiles: 1,
                imageUrls: ["https://example.com/remote.png"],
                localImagePaths: ["uploads/screenshot.png"],
                localFilePaths: ["uploads/spec.md"],
                localFileDetails: [],
              },
            }),
          ]}
          threadRuntimeDisplayStatus="idle"
        />
      </PluginComposerHostProvider>,
    );

    selectMessageMenuItem("Add to chat");
    expect(composer.draft()).toEqual({
      text: "> Quote this agent response.\n",
      mentions: [],
      attachments: [
        {
          type: "localImage",
          path: "uploads/screenshot.png",
          name: "screenshot.png",
        },
        {
          type: "localFile",
          path: "uploads/spec.md",
          name: "spec.md",
        },
      ],
    });
  });

  it("passes regular user message text to add-to-chat", () => {
    const composer = testComposer();
    renderWithRouter(
      <PluginComposerHostProvider value={composer.host}>
        <ThreadTimelineRows
          timelineRows={[
            conversationRow({
              role: "user",
              text: "  Quote this user prompt.  ",
            }),
          ]}
          threadRuntimeDisplayStatus="idle"
        />
      </PluginComposerHostProvider>,
    );

    selectMessageMenuItem("Add to chat");
    expect(composer.draft().text).toBe("> Quote this user prompt.\n");
  });

  it("passes user message attachments to add-to-chat", () => {
    const composer = testComposer();
    renderWithRouter(
      <PluginComposerHostProvider value={composer.host}>
        <ThreadTimelineRows
          timelineRows={[
            conversationRow({
              role: "user",
              text: "  Quote this user prompt.  ",
              attachments: {
                webImages: 1,
                localImages: 1,
                localFiles: 1,
                imageUrls: ["https://example.com/remote.png"],
                localImagePaths: ["uploads/screenshot.png"],
                localFilePaths: ["uploads/spec.md"],
                localFileDetails: [],
              },
            }),
          ]}
          threadRuntimeDisplayStatus="idle"
        />
      </PluginComposerHostProvider>,
    );

    selectMessageMenuItem("Add to chat");
    expect(composer.draft()).toEqual({
      text: "> Quote this user prompt.\n",
      mentions: [],
      attachments: [
        {
          type: "localImage",
          path: "uploads/screenshot.png",
          name: "screenshot.png",
        },
        {
          type: "localFile",
          path: "uploads/spec.md",
          name: "spec.md",
        },
      ],
    });
  });

  it("shows add-to-chat for attachment-only user messages", () => {
    const composer = testComposer();
    renderWithRouter(
      <PluginComposerHostProvider value={composer.host}>
        <ThreadTimelineRows
          timelineRows={[
            conversationRow({
              role: "user",
              text: "",
              attachments: {
                webImages: 0,
                localImages: 0,
                localFiles: 1,
                imageUrls: [],
                localImagePaths: [],
                localFilePaths: ["uploads/spec.md"],
                localFileDetails: [],
              },
            }),
          ]}
          threadRuntimeDisplayStatus="idle"
        />
      </PluginComposerHostProvider>,
    );

    selectMessageMenuItem("Add to chat");
    expect(composer.draft()).toEqual({
      text: "",
      mentions: [],
      attachments: [
        {
          type: "localFile",
          path: "uploads/spec.md",
          name: "spec.md",
        },
      ],
    });
  });

  it("hides user message add-to-chat when the thread has no composer here", () => {
    const markup = toMarkup(
      <ThreadTimelineRows
        timelineRows={[
          conversationRow({
            role: "user",
            text: "No composer for this thread here.",
          }),
        ]}
        threadRuntimeDisplayStatus="idle"
      />,
    );

    expect(markup).toContain('aria-label="Copy message"');
    expect(markup).not.toContain('aria-label="Add to chat"');
  });

  it.each([
    "mixed",
    "code",
    "inline-code",
    "partial-link",
    "boundary-spill",
  ] as const)(
    "adds a %s selection to chat with its Markdown preserved",
    async (mode) => {
      const composer = testComposer();
      const markdown =
        "- **First** [docs](https://example.com)\n- Second\n\n```ts\nconst x = 1;\n\nconst y = 2;\n```\n\n`pnpm --version`";
      const { container } = renderWithRouter(
        <PluginComposerHostProvider value={composer.host}>
          <ThreadTimelineRows
            timelineRows={[
              conversationRow({ role: "assistant", text: markdown }),
            ]}
            threadRuntimeDisplayStatus="idle"
          />
        </PluginComposerHostProvider>,
      );
      const prose = container.querySelector("[data-sidebar-swipe-selectable]")!;
      const range = document.createRange();
      let expected = markdown;
      if (mode === "code") {
        range.selectNodeContents(prose.querySelector("pre code")!);
        expected = "const x = 1;\n\nconst y = 2;";
      } else if (mode === "inline-code") {
        range.selectNodeContents(prose.querySelector("p > code")!);
        expected = "`pnpm --version`";
      } else if (mode === "partial-link") {
        const text = prose.querySelector("a")!.firstChild!;
        range.setStart(text, 1);
        range.setEnd(text, 3);
        expected = "[oc](https://example.com)";
      } else {
        range.selectNodeContents(prose);
        if (mode === "boundary-spill") range.setEndAfter(prose);
      }
      const rect = new DOMRect(10, 30, 100, 20);
      Object.defineProperties(range, {
        getBoundingClientRect: { value: () => rect },
        getClientRects: { value: () => ({ length: 1, item: () => rect }) },
      });
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      fireEvent(document, new Event("selectionchange"));
      fireEvent.click(
        await screen.findByRole("button", { name: "Add to chat" }),
      );
      expect(composer.draft().text).toBe(quoted(expected));
      expect(selection.rangeCount).toBe(0);
    },
  );

  it("does not let the previously selected row clear a new row selection", async () => {
    const composer = testComposer();
    const frameCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frameCallbacks.push(callback);
      return frameCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    const flushSelectionFrames = async () => {
      await act(async () => {
        while (frameCallbacks.length > 0) {
          frameCallbacks.shift()?.(performance.now());
        }
      });
    };

    renderWithRouter(
      <PluginComposerHostProvider value={composer.host}>
        <ThreadTimelineRows
          timelineRows={[
            conversationRow({
              id: "earlier_selection_row",
              role: "assistant",
              text: "Select this earlier answer.",
              sourceSeqEnd: 20,
            }),
            conversationRow({
              id: "later_selection_row",
              role: "assistant",
              text: "Select this later answer.",
              sourceSeqEnd: 40,
            }),
          ]}
          threadRuntimeDisplayStatus="idle"
        />
      </PluginComposerHostProvider>,
    );

    const laterTextNode = screen.getByText(
      "Select this later answer.",
    ).firstChild;
    expect(laterTextNode).not.toBeNull();
    mockWindowSelection({ node: laterTextNode!, text: "later answer" });
    fireEvent(document, new Event("selectionchange"));
    await flushSelectionFrames();
    await screen.findByRole("button", { name: "Add to chat" });

    const earlierTextNode = screen.getByText(
      "Select this earlier answer.",
    ).firstChild;
    expect(earlierTextNode).not.toBeNull();
    mockWindowSelection({ node: earlierTextNode!, text: "earlier answer" });
    fireEvent(document, new Event("selectionchange"));
    await flushSelectionFrames();
    fireEvent.click(await screen.findByRole("button", { name: "Add to chat" }));

    expect(composer.draft().text).toBe("> earlier answer\n");
  });

  it("shows the floating selection menu on coarse pointers", async () => {
    mockSelectionMenuMedia({ isPointerCoarse: true });
    const composer = testComposer();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(performance.now());
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    renderWithRouter(
      <PluginComposerHostProvider value={composer.host}>
        <ThreadTimelineRows
          timelineRows={[
            conversationRow({
              role: "assistant",
              text: "Mobile selection should expose chat actions.",
            }),
          ]}
          threadRuntimeDisplayStatus="idle"
        />
      </PluginComposerHostProvider>,
    );
    const textNode = screen.getByText(
      "Mobile selection should expose chat actions.",
    ).firstChild;
    expect(textNode).not.toBeNull();
    mockWindowSelection({
      node: textNode!,
      text: "chat actions",
    });

    await act(async () => {
      fireEvent(document, new Event("selectionchange"));
    });

    const addToChat = await screen.findByRole("button", {
      name: "Add to chat",
    });
    fireEvent.click(addToChat);
    expect(composer.draft().text).toBe("> chat actions\n");
  });

  it("keeps the floating selection menu on compact fine-pointer viewports", async () => {
    mockSelectionMenuMedia({ isCompactViewport: true });
    const composer = testComposer();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(performance.now());
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    renderWithRouter(
      <PluginComposerHostProvider value={composer.host}>
        <ThreadTimelineRows
          timelineRows={[
            conversationRow({
              role: "assistant",
              text: "Compact fine pointer keeps the floating selection menu.",
            }),
          ]}
          threadRuntimeDisplayStatus="idle"
        />
      </PluginComposerHostProvider>,
    );
    const textNode = screen.getByText(
      "Compact fine pointer keeps the floating selection menu.",
    ).firstChild;
    expect(textNode).not.toBeNull();
    mockWindowSelection({
      node: textNode!,
      text: "floating selection menu",
    });

    fireEvent(document, new Event("selectionchange"));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Add to chat" })).toBeTruthy(),
    );
  });

  it("ignores thread-search scroll state for a different thread", () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(performance.now());
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    const scrollIntoView = vi
      .spyOn(HTMLElement.prototype, "scrollIntoView")
      .mockImplementation(() => {});

    const { container } = renderWithRouter(
      <ThreadTimelineRows
        threadId="thr_side_chat"
        timelineRows={[
          conversationRow({
            id: "side_chat_message",
            role: "assistant",
            text: "Side chat answer.",
            sourceSeqStart: 12,
            sourceSeqEnd: 12,
            threadId: "thr_side_chat",
          }),
        ]}
        threadRuntimeDisplayStatus="idle"
      />,
      [
        {
          pathname: "/thread",
          state: { searchMessageSeq: 12, searchThreadId: "thr_main" },
        },
      ],
    );

    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(
      container
        .querySelector('[data-timeline-row-id="side_chat_message"]')
        ?.classList.contains("bb-search-flash"),
    ).toBe(false);
  });

  it("scrolls thread-search matches to the nested row instead of the containing parent", async () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(performance.now());
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
      () => {},
    );

    const { container } = renderWithRouter(
      <ThreadTimelineRows
        threadId="thr_main"
        timelineRows={[
          turnRow({
            id: "turn_with_match",
            sourceSeqStart: 10,
            sourceSeqEnd: 20,
            children: [
              conversationRow({
                id: "nested_match",
                role: "assistant",
                text: "Nested answer containing the search result.",
                sourceSeqStart: 12,
                sourceSeqEnd: 12,
                threadId: "thr_main",
              }),
            ],
            threadId: "thr_main",
          }),
        ]}
        threadRuntimeDisplayStatus="idle"
      />,
      [
        {
          pathname: "/thread",
          state: { searchMessageSeq: 12, searchThreadId: "thr_main" },
        },
      ],
    );

    const parentRow = container.querySelector(
      '[data-timeline-row-id="turn_with_match"]',
    );
    const nestedRow = await waitFor(() => {
      const row = container.querySelector(
        '[data-timeline-row-id="nested_match"]',
      );
      if (row === null) {
        throw new Error("Nested search row was not rendered");
      }
      return row;
    });

    await waitFor(() =>
      expect(nestedRow.classList.contains("bb-search-flash")).toBe(true),
    );
    expect(parentRow?.classList.contains("bb-search-flash")).toBe(false);
    await waitFor(() => {
      expect(
        container.querySelector<HTMLElement>(
          '[data-timeline-row-list="top-level"]',
        )?.style.visibility,
      ).not.toBe("hidden");
    });
  });

  it("cancels a queued search reveal when the rows unmount", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      frames.delete(id);
    });
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
      () => {},
    );

    const view = renderWithRouter(
      <ThreadTimelineRows
        threadId="thr_main"
        timelineRows={[
          conversationRow({
            id: "match",
            role: "assistant",
            text: "Answer containing the search result.",
            sourceSeqStart: 12,
            sourceSeqEnd: 12,
            threadId: "thr_main",
          }),
        ]}
        threadRuntimeDisplayStatus="idle"
      />,
      [
        {
          pathname: "/thread",
          state: { searchMessageSeq: 12, searchThreadId: "thr_main" },
        },
      ],
    );
    expect(frames.size).toBeGreaterThan(0);
    act(() => {
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback(performance.now());
    });
    expect(HTMLElement.prototype.scrollIntoView).toHaveBeenCalled();
    expect(frames.size).toBeGreaterThan(0);
    view.unmount();

    const querySelector = vi.spyOn(document, "querySelector");
    act(() => {
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback(performance.now());
    });
    expect(querySelector).not.toHaveBeenCalled();
  });

  it("keeps the initial timeline hidden until an older linked message is positioned and stable", async () => {
    let resolvePage: (() => void) | undefined;
    const page = new Promise<void>((resolve) => {
      resolvePage = resolve;
    });
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      frames.delete(id);
    });
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
      () => {},
    );
    const onLoadOlderRows = vi.fn(() => page);
    const { container } = renderWithRouter(
      <SearchOlderRowsHarness onLoadOlderRows={onLoadOlderRows} />,
      [{ pathname: "/threads/thr_main", hash: "#msg=12" }],
    );
    await waitFor(() => expect(onLoadOlderRows).toHaveBeenCalledTimes(1));
    const list = container.querySelector<HTMLElement>(
      '[data-timeline-row-list="top-level"]',
    );
    expect(list?.style.visibility).toBe("hidden");
    await act(async () => resolvePage?.());
    const target = container.querySelector<HTMLElement>(
      '[data-timeline-row-id="older_match"]',
    );
    expect(target).not.toBeNull();
    expect(list?.style.visibility).toBe("hidden");
    expect(target?.classList.contains("bb-search-flash")).toBe(false);
    if (target === null) throw new Error("Expected linked message");
    let targetTop = 100;
    vi.spyOn(target, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, targetTop, 100, 80),
    );
    const runFrame = () => {
      act(() => {
        const pending = [...frames.values()];
        frames.clear();
        for (const callback of pending) callback(performance.now());
      });
    };
    runFrame();
    expect(list?.style.visibility).toBe("hidden");
    targetTop = 150;
    runFrame();
    expect(list?.style.visibility).toBe("hidden");
    expect(target.classList.contains("bb-search-flash")).toBe(false);
    for (let index = 0; index < 5; index += 1) {
      runFrame();
    }
    expect(list?.style.visibility).not.toBe("hidden");
    expect(target?.classList.contains("bb-search-flash")).toBe(true);
    expect(target?.scrollIntoView).toHaveBeenCalledWith({
      block: "start",
      inline: "nearest",
    });
  });

  it("loads older timeline rows before scrolling to an older thread-search match", async () => {
    const onLoadOlderRows = vi.fn();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(performance.now());
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
      () => {},
    );

    const { container } = renderWithRouter(
      <SearchOlderRowsHarness onLoadOlderRows={onLoadOlderRows} />,
      [
        {
          pathname: "/thread",
          state: { searchMessageSeq: 12, searchThreadId: "thr_main" },
        },
      ],
    );

    await waitFor(() => expect(onLoadOlderRows).toHaveBeenCalledTimes(1));
    const olderRow = await waitFor(() => {
      const row = container.querySelector(
        '[data-timeline-row-id="older_match"]',
      );
      if (row === null) {
        throw new Error("Older search row was not rendered");
      }
      return row;
    });

    await waitFor(() =>
      expect(olderRow.classList.contains("bb-search-flash")).toBe(true),
    );
  });

  it("does not retry failed older-row auto-loading until rows advance", async () => {
    const onLoadOlderRows = vi.fn();

    const { container } = renderWithRouter(
      <SearchOlderRowsFailedLoadHarness onLoadOlderRows={onLoadOlderRows} />,
      [
        {
          pathname: "/thread",
          state: { searchMessageSeq: 12, searchThreadId: "thr_main" },
        },
      ],
    );

    await waitFor(() => expect(onLoadOlderRows).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId("older-load-state").textContent).toBe("idle"),
    );
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });

    expect(onLoadOlderRows).toHaveBeenCalledTimes(1);
    expect(
      container.querySelector<HTMLElement>(
        '[data-timeline-row-list="top-level"]',
      )?.style.visibility,
    ).not.toBe("hidden");
  });

  it("renders plugin message actions on user and assistant rows with the narrow message reference", () => {
    const run = vi.fn();
    setPluginSlotRegistrations(
      "demo",
      messageActionRegistrationSet([
        { id: "summarize", title: "Summarize", icon: "Zap", run },
      ]),
    );
    const panel = {
      ...UNAVAILABLE_APP_PANEL_CONTROLLER,
      openTab: vi.fn(() => true),
      toggleTab: vi.fn(() => true),
      close: vi.fn(() => true),
    };
    const { container } = renderWithRouter(
      <AppNavigationHostProvider capabilities={{ panel }}>
        <ThreadTimelineRows
          threadId="thr_main"
          timelineRows={[
            conversationRow({
              id: "user_row",
              role: "user",
              text: "A user request.",
              sourceSeqEnd: 7,
              threadId: "thr_main",
            }),
            conversationRow({
              id: "assistant_row",
              role: "assistant",
              text: "An assistant answer.",
              sourceSeqEnd: 9,
              threadId: "thr_main",
            }),
          ]}
          threadRuntimeDisplayStatus="idle"
        />
      </AppNavigationHostProvider>,
    );

    const userRow = container.querySelector(
      '[data-timeline-row-id="user_row"]',
    );
    expect(userRow?.querySelector('[aria-label="Summarize"]')).not.toBeNull();

    const assistantRow = container.querySelector(
      '[data-timeline-row-id="assistant_row"]',
    );
    const assistantAction = assistantRow?.querySelector(
      '[aria-label="Summarize"]',
    );
    expect(assistantAction).not.toBeNull();
    fireEvent.click(assistantAction!);
    expect(run).toHaveBeenCalledTimes(1);
    const context = run.mock.calls[0]![0];
    expect(context.threadId).toBe("thr_main");
    expect(context.message).toEqual({
      id: "assistant_row",
      threadId: "thr_main",
      role: "assistant",
      text: "An assistant answer.",
      sourceSeqEnd: 9,
      experimental_messageSeq: 9,
      experimental_settled: true,
      experimental_attachments: [],
      experimental_imageUrls: [],
    });
    expect(context.selectedText).toBeUndefined();
    const panelTab = {
      id: "panel",
      context: { kind: "thread" },
      availability: "action",
    } as const;
    expect(context.panel.toggleTab({ tab: panelTab, params: { a: 1 } })).toBe(
      true,
    );
    expect(context.openPanel({ actionId: "panel", params: { a: 1 } })).toBe(
      true,
    );
    const intent = {
      tab: { ownerId: "plugin-thread:demo", tabId: "panel" },
      availability: "action",
      params: { a: 1 },
    };
    expect(panel.toggleTab).toHaveBeenCalledWith(intent);
    expect(panel.openTab).toHaveBeenCalledWith(intent);
  });

  it("runs actions against the message's thread when the surface has no thread identity", () => {
    const run = vi.fn();
    setPluginSlotRegistrations(
      "demo",
      messageActionRegistrationSet([
        { id: "summarize", title: "Summarize", run },
      ]),
    );
    renderWithRouter(
      <ThreadTimelineRows
        timelineRows={[
          conversationRow({
            role: "assistant",
            text: "An answer.",
            threadId: "thr_row",
          }),
        ]}
        threadRuntimeDisplayStatus="idle"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Summarize" }));
    expect(run.mock.calls[0]![0].threadId).toBe("thr_row");
  });

  it("contains plugin message action errors without breaking the timeline", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setPluginSlotRegistrations(
      "demo",
      messageActionRegistrationSet([
        {
          id: "explodes",
          title: "Explodes",
          run: () => {
            throw new Error("kaboom");
          },
        },
        {
          id: "rejects",
          title: "Rejects",
          run: () => Promise.reject(new Error("async kaboom")),
        },
      ]),
    );
    renderWithRouter(
      <ThreadTimelineRows
        threadId="thr_main"
        timelineRows={[
          conversationRow({
            role: "assistant",
            text: "An answer.",
            threadId: "thr_main",
          }),
        ]}
        threadRuntimeDisplayStatus="idle"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Explodes" }));
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('messageAction "explodes" failed: kaboom'),
    );
    fireEvent.click(screen.getByRole("button", { name: "Rejects" }));
    return waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('messageAction "rejects" failed: async kaboom'),
      ),
    );
  });

  it("renders consumer message actions filtered by role with the message reference", () => {
    const run = vi.fn();
    renderWithRouter(
      <ThreadTimelineRows
        threadId="thr_main"
        timelineRows={[
          conversationRow({
            id: "user_row",
            role: "user",
            text: "A user request.",
            sourceSeqEnd: 7,
            threadId: "thr_main",
          }),
          conversationRow({
            id: "assistant_row",
            role: "assistant",
            text: "An assistant answer.",
            sourceSeqEnd: 9,
            threadId: "thr_main",
          }),
        ]}
        instanceMessageActions={collectThreadChatMessageActions({
          pluginId: "demo",
          retiredActions: [
            {
              id: "send-to-main",
              icon: "ArrowTurnBackward",
              title: "Send to main thread",
              roles: ["assistant"],
              run,
            },
          ],
          actions: undefined,
        })}
        threadRuntimeDisplayStatus="idle"
      />,
    );

    const rowsWithAction = screen.getAllByRole("button", {
      name: "Send to main thread",
    });
    expect(rowsWithAction).toHaveLength(1);
    expect(
      rowsWithAction[0]!
        .closest("[data-timeline-row-id]")
        ?.getAttribute("data-timeline-row-id"),
    ).toBe("assistant_row");

    fireEvent.click(rowsWithAction[0]!);
    expect(run).toHaveBeenCalledWith({
      id: "assistant_row",
      threadId: "thr_main",
      role: "assistant",
      text: "An assistant answer.",
      sourceSeqEnd: 9,
      experimental_messageSeq: 9,
      experimental_settled: true,
      experimental_attachments: [],
      experimental_imageUrls: [],
    });
  });

  it("renders roleless consumer actions on both roles and contains run errors", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    renderWithRouter(
      <ThreadTimelineRows
        threadId="thr_main"
        timelineRows={[
          conversationRow({
            id: "user_row",
            role: "user",
            text: "A user request.",
            threadId: "thr_main",
          }),
          conversationRow({
            id: "assistant_row",
            role: "assistant",
            text: "An assistant answer.",
            threadId: "thr_main",
          }),
        ]}
        instanceMessageActions={collectThreadChatMessageActions({
          pluginId: "demo",
          retiredActions: [
            {
              id: "explodes",
              title: "Explodes",
              run: () => {
                throw new Error("kaboom");
              },
            },
          ],
          actions: undefined,
        })}
        threadRuntimeDisplayStatus="idle"
      />,
    );

    const buttons = screen.getAllByRole("button", { name: "Explodes" });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]!);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        'messageAction "thread-chat/explodes" failed: kaboom',
      ),
    );
  });

  it("passes the recorded steer sequence to slot and consumer actions", () => {
    const slotRun = vi.fn();
    const consumerRun = vi.fn();
    setPluginSlotRegistrations(
      "demo",
      messageActionRegistrationSet([
        { id: "link", title: "Plugin link", run: slotRun },
      ]),
    );
    renderWithRouter(
      <ThreadTimelineRows
        threadId="thr_main"
        timelineRows={[
          {
            ...conversationRow({
              role: "user",
              text: "A steer.",
              threadId: "thr_main",
              sourceSeqEnd: 19,
            }),
            messageSeq: 12,
          },
        ]}
        instanceMessageActions={collectThreadChatMessageActions({
          pluginId: "demo",
          retiredActions: [
            { id: "link", title: "Consumer link", run: consumerRun },
          ],
          actions: undefined,
        })}
        threadRuntimeDisplayStatus="idle"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Plugin link" }));
    fireEvent.click(screen.getByRole("button", { name: "Consumer link" }));
    expect(slotRun.mock.calls[0]![0].message).toMatchObject({
      sourceSeqEnd: 19,
      experimental_messageSeq: 12,
    });
    expect(consumerRun.mock.calls[0]![0]).toMatchObject({
      sourceSeqEnd: 19,
      experimental_messageSeq: 12,
    });
  });

  it("shows an item only on the messages it returns an action for", () => {
    setPluginSlotRegistrations(
      "demo",
      messageActionRegistrationSet([
        {
          id: "reply",
          title: "Reply",
          experimental_item: ({ message }) =>
            message.role === "assistant"
              ? { label: "Reply here", run: vi.fn() }
              : null,
        },
      ]),
    );
    renderWithRouter(
      <ThreadTimelineRows
        threadId="thr_main"
        timelineRows={[
          conversationRow({ id: "user_row", role: "user", text: "Ask." }),
          conversationRow({
            id: "assistant_row",
            role: "assistant",
            text: "Answer.",
          }),
        ]}
        threadRuntimeDisplayStatus="idle"
      />,
    );
    const rows = screen
      .getAllByRole("button", { name: "Reply here" })
      .map((button) =>
        button
          .closest("[data-timeline-row-id]")
          ?.getAttribute("data-timeline-row-id"),
      );
    expect(rows).toEqual(["assistant_row"]);
  });

  it("hides or disables an item per message from its thread", () => {
    const run = vi.fn();
    const item = vi.fn(
      ({ thread }: ExperimentalMessageActionItemInput<unknown>) =>
        thread.archivedAt !== null
          ? null
          : {
              label: "Fork elsewhere",
              disabled: thread.environmentId === null,
              run,
            },
    );
    setPluginSlotRegistrations(
      "demo",
      messageActionRegistrationSet([
        { id: "fork-elsewhere", title: "Fork", experimental_item: item },
      ]),
    );
    const rows = [
      conversationRow({ id: "assistant_row", role: "assistant", text: "Hi." }),
    ];
    const renderThread = (overrides: Partial<ThreadResponse>) => (
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ThreadTimelineRows
            threadId="thr_main"
            thread={toExperimentalThread(
              makeThreadResponse({ id: "thr_main", ...overrides }),
            )}
            timelineRows={rows}
            threadRuntimeDisplayStatus="idle"
          />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const { rerender } = render(renderThread({ archivedAt: 1 }));
    expect(screen.queryByRole("button", { name: "Fork elsewhere" })).toBeNull();
    expect(item.mock.calls[0]![0]).toMatchObject({
      thread: { id: "thr_main", archivedAt: 1 },
      message: { id: "assistant_row", experimental_settled: true },
      requestEdit: null,
      composer: null,
      data: undefined,
    });

    rerender(renderThread({ environmentId: null }));
    const disabled = screen.getByRole("button", { name: "Fork elsewhere" });
    expect(disabled.hasAttribute("disabled")).toBe(true);

    rerender(renderThread({}));
    fireEvent.click(screen.getByRole("button", { name: "Fork elsewhere" }));
    expect(run).toHaveBeenCalledWith({ invokedFrom: "button" });
  });

  it("offers bb's Fork only with a composer on an unarchived thread with an environment", async () => {
    const forkOffered = async (
      overrides: Partial<ThreadResponse>,
      withComposer = true,
    ) => {
      const rows = (
        <ThreadTimelineRows
          threadId="thr_main"
          thread={toExperimentalThread(
            makeThreadResponse({ id: "thr_main", ...overrides }),
          )}
          timelineRows={[
            conversationRow({
              role: "assistant",
              text: "Fork from here.",
              threadId: "thr_main",
            }),
          ]}
          forkable
          threadRuntimeDisplayStatus="idle"
        />
      );
      renderWithRouter(
        withComposer ? (
          <PluginComposerHostProvider value={testComposer("thr_main").host}>
            {rows}
          </PluginComposerHostProvider>
        ) : (
          rows
        ),
      );
      await act(async () => {});
      fireEvent.pointerDown(
        screen.getByRole("button", { name: "Message actions" }),
      );
      const offered =
        screen.queryByRole("menuitem", { name: "Fork into new thread" }) !==
        null;
      cleanup();
      return offered;
    };
    expect(await forkOffered({})).toBe(true);
    expect(await forkOffered({ archivedAt: 1 })).toBe(false);
    expect(await forkOffered({ environmentId: null })).toBe(false);
    expect(await forkOffered({ providerId: "unknown-provider" })).toBe(false);
    expect(await forkOffered({}, false)).toBe(false);
  });

  it("forks through the public fork API once per click and opens the fork", async () => {
    const pending = createDeferredPromise<ThreadResponse>();
    const fork = vi.spyOn(sdk.threads, "fork").mockReturnValue(pending.promise);
    renderWithRouter(
      <PluginActionContextProvider>
        <PluginComposerHostProvider value={testComposer("thr_main").host}>
          <ThreadTimelineRows
            threadId="thr_main"
            timelineRows={[
              conversationRow({
                role: "assistant",
                text: "Fork from here.",
                sourceSeqEnd: 7,
                threadId: "thr_main",
              }),
            ]}
            forkable
            threadRuntimeDisplayStatus="idle"
          />
        </PluginComposerHostProvider>
        <LocationProbe />
      </PluginActionContextProvider>,
    );
    await act(async () => {});

    selectMessageMenuItem("Fork into new thread");
    selectMessageMenuItem("Fork into new thread");
    await waitFor(() => expect(fork).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(fork).toHaveBeenCalledTimes(1);
    expect(fork).toHaveBeenCalledWith({
      sourceThreadId: "thr_main",
      sourceSeqEnd: 7,
      origin: "app",
    });

    await act(async () => {
      pending.resolve(
        makeThreadResponse({
          id: "thr_fork",
          projectId: "proj_main",
          originKind: "fork",
          sourceThreadId: "thr_main",
        }),
      );
      await pending.promise;
    });
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        "/projects/proj_main/threads/thr_fork",
      ),
    );
  });

  it("stays on the source thread when the fork is rejected and lets the user retry", async () => {
    const fork = vi
      .spyOn(sdk.threads, "fork")
      .mockRejectedValue(new Error("fork_source_session_unavailable"));
    renderWithRouter(
      <PluginActionContextProvider>
        <PluginComposerHostProvider value={testComposer("thr_main").host}>
          <ThreadTimelineRows
            threadId="thr_main"
            timelineRows={[
              conversationRow({
                role: "assistant",
                text: "Fork from here.",
                threadId: "thr_main",
              }),
            ]}
            forkable
            threadRuntimeDisplayStatus="idle"
          />
        </PluginComposerHostProvider>
        <LocationProbe />
      </PluginActionContextProvider>,
    );
    await act(async () => {});

    selectMessageMenuItem("Fork into new thread");
    await waitFor(() => expect(fork).toHaveBeenCalledTimes(1));
    await act(async () => {});
    selectMessageMenuItem("Fork into new thread");
    await waitFor(() => expect(fork).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("location").textContent).toBe("/");
  });

  it("gives message actions only their own thread's composer, including its queued-message editor", () => {
    setPluginSlotRegistrations(
      "demo",
      messageActionRegistrationSet([
        {
          id: "needs-composer",
          title: "Needs composer",
          experimental_item: ({ composer }) =>
            composer === null
              ? null
              : { label: "Needs composer", run: vi.fn() },
        },
      ]),
    );
    const rows = [
      conversationRow({
        id: "assistant_row",
        role: "assistant",
        text: "Quote me.",
        threadId: "thr_main",
      }),
    ];
    const timeline = (host: PluginComposerHost) => (
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <PluginComposerHostProvider value={host}>
            <ThreadTimelineRows
              threadId="thr_main"
              timelineRows={rows}
              threadRuntimeDisplayStatus="idle"
            />
          </PluginComposerHostProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
    const otherThread = testComposer("thr_other");
    const { rerender } = render(timeline(otherThread.host));
    expect(screen.queryByRole("button", { name: "Needs composer" })).toBeNull();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Message actions" }),
    );
    expect(screen.queryByRole("menuitem", { name: "Add to chat" })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    const queuedEdit = testComposer("thr_main");
    rerender(
      timeline({
        ...queuedEdit.host,
        scope: {
          kind: "queued-message",
          threadId: "thr_main",
          queuedMessageId: "queued_1",
          projectId: "proj_test",
          environmentId: null,
        },
      }),
    );
    expect(
      screen.getByRole("button", { name: "Needs composer" }),
    ).not.toBeNull();
    selectMessageMenuItem("Add to chat");
    expect(queuedEdit.draft().text).toBe("> Quote me.\n");
    expect(otherThread.draft().text).toBe("");
  });

  it("orders a menu-only action among bb's own menu rows and keeps it out of the row", async () => {
    setPluginSlotRegistrations(
      "demo",
      messageActionRegistrationSet([
        {
          id: "between",
          title: "Between",
          experimental_placement: "menu",
          experimental_order: 15,
          experimental_item: () => ({
            label: "Between add and fork",
            run: vi.fn(),
          }),
        },
      ]),
    );
    renderWithRouter(
      <PluginComposerHostProvider value={testComposer("thr_main").host}>
        <ThreadTimelineRows
          threadId="thr_main"
          projectId="proj_main"
          timelineRows={[
            conversationRow({
              id: "assistant_row",
              role: "assistant",
              text: "Hi.",
            }),
          ]}
          forkable
          threadRuntimeDisplayStatus="idle"
        />
      </PluginComposerHostProvider>,
    );
    await act(async () => {});
    expect(
      screen.queryByRole("button", { name: "Between add and fork" }),
    ).toBeNull();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "Message actions" }),
    );
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual([
      "Copy link",
      "Add to chat",
      "Between add and fork",
      "Fork into new thread",
    ]);
  });

  it("lists an unordered plugin action's overflow row between bb's Copy link and Add to chat", async () => {
    mockSelectionMenuMedia({ isCompactViewport: true, isPointerCoarse: true });
    setPluginSlotRegistrations(
      "demo",
      messageActionRegistrationSet([
        { id: "summarize", title: "Summarize", run: vi.fn() },
      ]),
    );
    const { container } = renderWithRouter(
      <PluginComposerHostProvider value={testComposer("thr_main").host}>
        <ThreadTimelineRows
          threadId="thr_main"
          projectId="proj_main"
          timelineRows={[
            conversationRow({
              id: "earlier_row",
              role: "assistant",
              text: "A.",
            }),
            conversationRow({
              id: "latest_row",
              role: "assistant",
              text: "B.",
            }),
          ]}
          forkable
          threadRuntimeDisplayStatus="idle"
        />
      </PluginComposerHostProvider>,
    );
    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-timeline-row-id="earlier_row"] [aria-label="Message actions"]',
    );
    fireEvent.click(trigger!);
    const drawer = await screen.findByRole("dialog", {
      name: "Message actions",
    });
    const items = await within(drawer).findAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Copy link",
      "Copy message",
      "Summarize",
      "Add to chat",
      "Fork into new thread",
    ]);
  });

  it("shows a selection-only action in the selection menu after bb's Add to chat, with the selection's Markdown", async () => {
    const run = vi.fn();
    const selectionItem = vi.fn(
      (_input: ExperimentalMessageActionSelectionInput<unknown>) => ({
        label: "Quote selection",
        run,
      }),
    );
    const composer = testComposer("thr_main");
    setPluginSlotRegistrations(
      "demo",
      messageActionRegistrationSet([
        {
          id: "quote",
          title: "Quote",
          experimental_selectionItem: selectionItem,
        },
      ]),
    );
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(performance.now());
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    renderWithRouter(
      <PluginComposerHostProvider value={composer.host}>
        <ThreadTimelineRows
          threadId="thr_main"
          timelineRows={[
            conversationRow({
              id: "selectable_row",
              role: "assistant",
              text: "Select part of this answer.",
            }),
          ]}
          threadRuntimeDisplayStatus="idle"
        />
      </PluginComposerHostProvider>,
    );
    expect(
      screen.queryByRole("button", { name: "Quote selection" }),
    ).toBeNull();
    const textNode = screen.getByText("Select part of this answer.").firstChild;
    mockWindowSelection({ node: textNode!, text: "part of this answer" });
    fireEvent(document, new Event("selectionchange"));
    const quote = await screen.findByRole("button", {
      name: "Quote selection",
    });
    const menuLabels = [
      ...quote.parentElement!.parentElement!.querySelectorAll("button"),
    ].map((button) => button.textContent);
    expect(menuLabels).toEqual(["Add to chat", "Quote selection"]);
    fireEvent.click(quote);
    expect(run).toHaveBeenCalledWith({ invokedFrom: "selection" });
    expect(selectionItem.mock.lastCall![0]).toMatchObject({
      message: { id: "selectable_row" },
      selection: {
        text: "part of this answer",
        markdown: "part of this answer",
      },
    });
  });

  it("evaluates items with the data useData collects for the timeline's thread", async () => {
    let pinned = "first";
    const listeners = new Set<() => void>();
    const subscribe = (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    const threadIdInputs: string[] = [];
    function usePinnedData({ threadId }: { threadId: string }) {
      threadIdInputs.push(threadId);
      return useSyncExternalStore(subscribe, () => pinned);
    }
    setPluginSlotRegistrations(
      "demo",
      messageActionRegistrationSet([
        {
          id: "pin",
          title: "Pin",
          experimental_useData: usePinnedData,
          experimental_item: ({ data }) => ({
            label: `Pinned ${String(data)}`,
            run: vi.fn(),
          }),
        },
      ]),
    );
    const view = renderWithRouter(
      <ThreadTimelineRows
        threadId="thr_main"
        timelineRows={[conversationRow({ role: "assistant", text: "Hi." })]}
        threadRuntimeDisplayStatus="idle"
      />,
    );
    expect(
      await screen.findByRole("button", { name: "Pinned first" }),
    ).not.toBeNull();
    expect(new Set(threadIdInputs)).toEqual(new Set(["thr_main"]));

    act(() => {
      pinned = "second";
      for (const listener of listeners) listener();
    });
    expect(
      await screen.findByRole("button", { name: "Pinned second" }),
    ).not.toBeNull();

    view.unmount();
    expect(listeners.size).toBe(0);
  });

  it("rejects ThreadChat actions that carry slot-only fields", () => {
    expect(() =>
      collectThreadChatMessageActions({
        pluginId: "demo",
        retiredActions: undefined,
        actions: [
          {
            id: "with-data",
            title: "With data",
            experimental_item: () => null,
            ...({ experimental_useData: () => 1 } as object),
          },
        ],
      }),
    ).toThrow(/"experimental_useData" is not supported/);
  });

  it("runs ThreadChat's own actions with the full message action input", () => {
    const run = vi.fn();
    const inputs: ExperimentalMessageActionItemInput<undefined>[] = [];
    renderWithRouter(
      <PluginComposerHostProvider value={testComposer("thr_main").host}>
        <ThreadTimelineRows
          threadId="thr_main"
          timelineRows={[
            conversationRow({ id: "user_row", role: "user", text: "Ask." }),
            conversationRow({
              id: "assistant_row",
              role: "assistant",
              text: "Answer.",
            }),
          ]}
          instanceMessageActions={collectThreadChatMessageActions({
            pluginId: "demo",
            retiredActions: undefined,
            actions: [
              {
                id: "send-to-main",
                title: "Send",
                experimental_placement: "menu",
                experimental_item: (input) => {
                  if (input.message.role !== "assistant") return null;
                  inputs.push(input);
                  return { label: "Send to main thread", run };
                },
              },
            ],
          })}
          threadRuntimeDisplayStatus="idle"
        />
      </PluginComposerHostProvider>,
    );
    const menus = screen.getAllByRole("button", { name: "Message actions" });
    fireEvent.pointerDown(menus[0]!);
    expect(
      screen.queryByRole("menuitem", { name: "Send to main thread" }),
    ).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    fireEvent.pointerDown(menus[1]!);
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Send to main thread" }),
    );
    expect(run).toHaveBeenCalledWith({ invokedFrom: "menu" });
    const input = inputs.at(-1)!;
    expect(input.thread.id).toBe("thr_main");
    expect(input.message.id).toBe("assistant_row");
    expect(input.composer).not.toBeNull();
  });

  it("passes the highlighted text to plugin selection actions", async () => {
    const run = vi.fn();
    setPluginSlotRegistrations(
      "demo",
      messageActionRegistrationSet([
        { id: "summarize", title: "Summarize selection", run },
      ]),
    );
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(performance.now());
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    renderWithRouter(
      <ThreadTimelineRows
        threadId="thr_main"
        timelineRows={[
          conversationRow({
            id: "selectable_row",
            role: "assistant",
            text: "Select part of this answer.",
            sourceSeqEnd: 11,
            threadId: "thr_main",
          }),
        ]}
        threadRuntimeDisplayStatus="idle"
      />,
    );
    const textNode = screen.getByText("Select part of this answer.").firstChild;
    expect(textNode).not.toBeNull();
    mockWindowSelection({ node: textNode!, text: "part of this answer" });

    fireEvent(document, new Event("selectionchange"));
    const selectionAction = await waitFor(() => {
      const menuButton = screen
        .getAllByRole("button", { name: "Summarize selection" })
        .find((button) => !button.hasAttribute("aria-label"));
      if (menuButton === undefined) {
        throw new Error("Selection menu action not rendered yet");
      }
      return menuButton;
    });
    fireEvent.click(selectionAction);

    expect(run).toHaveBeenCalledTimes(1);
    const context = run.mock.calls[0]![0];
    expect(context.selectedText).toBe("part of this answer");
    expect(context.message).toEqual({
      id: "selectable_row",
      threadId: "thr_main",
      role: "assistant",
      text: "Select part of this answer.",
      sourceSeqEnd: 11,
      experimental_messageSeq: 11,
      experimental_settled: true,
      experimental_attachments: [],
      experimental_imageUrls: [],
    });
    expect(context.openPanel({ actionId: "panel" })).toBe(false);
  });

  it("forces a manually collapsed same-thread search ancestor open", async () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(performance.now());
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
      () => {},
    );

    const { container } = renderWithRouter(
      <SameThreadSearchNavigationHarness />,
      ["/thread"],
    );

    expect(
      container.querySelector('[data-timeline-row-id="nested_match"]'),
    ).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { expanded: true }));
    await waitFor(() =>
      expect(
        container.querySelector('[data-timeline-row-id="nested_match"]'),
      ).toBeNull(),
    );

    fireEvent.click(screen.getByRole("button", { name: "Open search match" }));
    const nestedRow = await waitFor(() => {
      const row = container.querySelector(
        '[data-timeline-row-id="nested_match"]',
      );
      if (row === null) {
        throw new Error("Nested search row was not rendered");
      }
      return row;
    });

    await waitFor(() =>
      expect(nestedRow.classList.contains("bb-search-flash")).toBe(true),
    );
  });
});

describe("ThreadTimelineRows shared message column width", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps older touch actions in the shared drawer after measuring the row list", async () => {
    mockSelectionMenuMedia({ isCompactViewport: true, isPointerCoarse: true });
    const observations: { callback: ResizeObserverCallback; node: Element }[] =
      [];
    class ControlledResizeObserver {
      readonly #callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.#callback = callback;
      }
      observe(node: Element) {
        observations.push({ callback: this.#callback, node });
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", ControlledResizeObserver);

    const { container } = renderWithRouter(
      <PluginComposerHostProvider value={testComposer("thread-1").host}>
        <ThreadTimelineRows
          timelineRows={[
            conversationRow({
              id: "earlier_agent_message",
              role: "assistant",
              text: "An earlier answer.",
            }),
            conversationRow({
              id: "latest_agent_message",
              role: "assistant",
              text: "The latest answer.",
            }),
          ]}
          forkable
          threadRuntimeDisplayStatus="idle"
        />
      </PluginComposerHostProvider>,
    );

    act(() => {
      for (const { callback, node } of observations) {
        if (!node.hasAttribute("data-timeline-row-list")) continue;
        callback(
          [
            {
              target: node,
              contentRect: { width: 358, height: 600 },
            } as unknown as ResizeObserverEntry,
          ],
          undefined as unknown as ResizeObserver,
        );
      }
    });

    const earlierMessage = container.querySelector(
      '[data-timeline-row-id="earlier_agent_message"]',
    );
    const trigger = earlierMessage?.querySelector<HTMLButtonElement>(
      '[aria-label="Message actions"]',
    );
    if (!trigger) throw new Error("Missing overflow trigger");
    fireEvent.click(trigger);

    await screen.findByRole("dialog", { name: "Message actions" });
    expect(document.body.querySelector('[data-side="top"]')).toBeNull();
    expect(
      earlierMessage?.querySelector('[aria-label="Copy message"]'),
    ).toBeNull();
    expect(
      earlierMessage?.querySelector('[aria-label="Fork into new thread"]'),
    ).toBeNull();
    expect(
      await screen.findByRole("menuitem", { name: "Copy message" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("menuitem", { name: "Fork into new thread" }),
    ).toBeTruthy();
  });

  it("does not expand older touch actions in place at the former width threshold", async () => {
    mockSelectionMenuMedia({ isCompactViewport: true, isPointerCoarse: true });
    const observations: { callback: ResizeObserverCallback; node: Element }[] =
      [];
    class ControlledResizeObserver {
      readonly #callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.#callback = callback;
      }
      observe(node: Element) {
        observations.push({ callback: this.#callback, node });
      }
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", ControlledResizeObserver);

    const { container } = renderWithRouter(
      <PluginComposerHostProvider value={testComposer("thread-1").host}>
        <ThreadTimelineRows
          timelineRows={[
            conversationRow({
              id: "earlier_agent_message",
              role: "assistant",
              text: "An earlier answer.",
            }),
            conversationRow({
              id: "latest_agent_message",
              role: "assistant",
              text: "The latest answer.",
            }),
          ]}
          forkable
          threadRuntimeDisplayStatus="idle"
        />
      </PluginComposerHostProvider>,
    );
    const reportListWidth = (width: number) => {
      act(() => {
        for (const { callback, node } of observations) {
          if (!node.hasAttribute("data-timeline-row-list")) continue;
          callback(
            [
              {
                target: node,
                contentRect: { width, height: 600 },
              } as unknown as ResizeObserverEntry,
            ],
            undefined as unknown as ResizeObserver,
          );
        }
      });
    };
    const earlierMessage = container.querySelector(
      '[data-timeline-row-id="earlier_agent_message"]',
    );
    if (!earlierMessage) throw new Error("Missing earlier assistant row");
    const clickTrigger = () => {
      const trigger = earlierMessage.querySelector<HTMLButtonElement>(
        '[aria-label="Message actions"]',
      );
      if (!trigger) throw new Error("Missing overflow trigger");
      fireEvent.click(trigger);
    };

    reportListWidth(132);
    clickTrigger();
    await screen.findByRole("dialog", { name: "Message actions" });
    expect(document.body.querySelector('[data-side="top"]')).toBeNull();
    expect(
      earlierMessage.querySelector('[aria-label="Copy message"]'),
    ).toBeNull();
    expect(
      earlierMessage.querySelector('[aria-label="Fork into new thread"]'),
    ).toBeNull();
  });
});
