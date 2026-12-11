// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { PromptTextMention, ThreadListEntry } from "@bb/domain";
import { ThreadTimelineNavigationProvider } from "./ThreadTimelineNavigationContext";
import { ConversationMessageContent } from "./ConversationMessageContent";
import { ThreadTitleMentionResourcesProvider } from "@/components/thread/ThreadTitleMentions";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import type { TimelineTitleActionResolver } from "./TimelineTitleView";
import {
  TestQueryClientProvider,
  createQueryClientTestHarness,
} from "@/test/queryClientTestHarness";
import { makeThreadListEntry as makeThreadListEntryFixture } from "@bb/test-helpers/domain-fixtures";
import { GENERATED_MESSAGE_COLLAPSED_PREVIEW_CHAR_CAP } from "@bb/client-core";
import { generatedConversationCollapsedPreview } from "./GeneratedConversationMessage";

const MARKDOWN_BODY = [
  "# Final report",
  "",
  "Status: **done**. Handed off to @thread:thr_child.",
  "",
  "- migration landed",
  "- `pnpm test` green",
].join("\n");

function renderChildCompleted(text = MARKDOWN_BODY) {
  const token = "@thread:thr_child";
  const start = text.indexOf(token);
  const mentions: readonly PromptTextMention[] =
    start < 0
      ? []
      : [
          {
            start,
            end: start + token.length,
            resource: {
              kind: "thread",
              threadId: "thr_child",
              projectId: "proj_demo",
              label: "Rebuild comments",
            },
          },
        ];
  return render(
    <MemoryRouter>
      <RouteNavigationProvider>
        <ThreadTimelineNavigationProvider
          environmentId={null}
          hostId={null}
          onOpenLocalFileLink={() => false}
          resolveMentionLink={() => null}
          threadId="thr_parent"
          workspaceRootPath="/workspace"
        >
          <ConversationMessageContent
            role="user"
            compact={false}
            originPluginId={null}
            initiator="system"
            senderThreadId={null}
            senderThreadTitle={null}
            senderIsPluginSideChat={false}
            systemMessageKind="child-completed"
            systemMessageSubject={{
              kind: "thread",
              threadId: "thr_child",
              threadName: "Rebuild comments",
            }}
            attachments={null}
            mentions={mentions}
            text={text}
            timestamp={0}
            threadId="thr_parent"
            turnRequest={{
              kind: "message",
              status: "accepted",
              isGrouped: false,
            }}
            projectId="proj_demo"
          />
        </ThreadTimelineNavigationProvider>
      </RouteNavigationProvider>
    </MemoryRouter>,
    { wrapper: TestQueryClientProvider },
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("GeneratedConversationMessage images", () => {
  it("routes images in generated system messages through the current thread", () => {
    renderChildCompleted("![report](reports/result.png)");

    expect(
      screen.getByRole("img", { name: "report" }).getAttribute("src"),
    ).toBe(
      "/api/v1/threads/thr_parent/host-files/workspace/reports/result.png",
    );
  });
});

const AGENT_BODY = "# notes\nedited path:src/app.ts here";
const AGENT_PATH_TOKEN = "path:src/app.ts";
const AGENT_PATH_START = AGENT_BODY.indexOf(AGENT_PATH_TOKEN);
const OVERFLOWING_ONE_LINE_AGENT_BODY =
  "TEST RESULT refines the diagnosis — RULE OUT eviction. A fire-and-forget direct POST with no wait parameter and no client-held stream should still render the complete report after expansion.";
const RAW_THREAD_ID = "thr_dcwivn5n8w";
const RAW_THREAD_BODY = `Continue in ${RAW_THREAD_ID}; exact code reference \`${RAW_THREAD_ID}\`.\nMore details.`;

function threadListEntry(
  overrides: Partial<ThreadListEntry> = {},
): ThreadListEntry {
  return makeThreadListEntryFixture({
    id: "thr_test",
    projectId: "proj_demo",
    title: "Thread",
    titleFallback: "Thread",
    lastReadAt: 0,
    latestAttentionAt: 1,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  });
}

function renderAgentMessage(
  text = AGENT_BODY,
  {
    compact = false,
    senderIsPluginSideChat = false,
    senderThreadTitle = "Worker",
    onTitleAction,
    mentions: suppliedMentions,
  }: {
    compact?: boolean;
    mentions?: readonly PromptTextMention[];
    onTitleAction?: TimelineTitleActionResolver;
    senderIsPluginSideChat?: boolean;
    senderThreadTitle?: string;
  } = {},
) {
  const mentions =
    suppliedMentions ??
    (text === AGENT_BODY
      ? [
          {
            start: AGENT_PATH_START,
            end: AGENT_PATH_START + AGENT_PATH_TOKEN.length,
            resource: {
              kind: "path" as const,
              source: "workspace" as const,
              entryKind: "file" as const,
              path: "src/app.ts",
              label: "src/app.ts",
            },
          },
        ]
      : []);

  const rawMentionTarget = threadListEntry({
    id: RAW_THREAD_ID,
    projectId: "proj_target",
    title: "Raw agent mention target",
    titleFallback: "Raw agent mention target",
  });
  const { wrapper } = createQueryClientTestHarness();

  return render(
    <MemoryRouter>
      <RouteNavigationProvider>
        <ThreadTitleMentionResourcesProvider
          sectionNamesById={new Map()}
          projectNamesById={new Map()}
          threadById={new Map([[rawMentionTarget.id, rawMentionTarget]])}
        >
          <ConversationMessageContent
            role="user"
            compact={compact}
            originPluginId={null}
            initiator="agent"
            senderThreadId="thr_agent"
            senderThreadTitle={senderThreadTitle}
            senderIsPluginSideChat={senderIsPluginSideChat}
            onTitleAction={onTitleAction}
            systemMessageKind="unlabeled"
            systemMessageSubject={null}
            attachments={null}
            mentions={mentions}
            text={text}
            timestamp={0}
            turnRequest={{
              kind: "message",
              status: "accepted",
              isGrouped: false,
            }}
            projectId="proj_demo"
          />
        </ThreadTitleMentionResourcesProvider>
      </RouteNavigationProvider>
    </MemoryRouter>,
    { wrapper },
  );
}

function mockResizeObserverDeliveries(): () => void {
  const observers: Array<{
    callback: ResizeObserverCallback;
    instance: ResizeObserver;
    targets: Set<Element>;
  }> = [];

  class ResizeObserverMock {
    private readonly record: (typeof observers)[number];
    constructor(callback: ResizeObserverCallback) {
      this.record = {
        callback,
        instance: this as unknown as ResizeObserver,
        targets: new Set(),
      };
      observers.push(this.record);
    }
    observe(target: Element): void {
      this.record.targets.add(target);
    }
    unobserve(target: Element): void {
      this.record.targets.delete(target);
    }
    disconnect(): void {
      this.record.targets.clear();
    }
  }

  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
  return () => {
    act(() => {
      for (const { callback, instance, targets } of observers) {
        callback(
          Array.from(
            targets,
            (target) => ({ target }) as unknown as ResizeObserverEntry,
          ),
          instance,
        );
      }
    });
  };
}

function mockInnerPreviewTextOverflow(text: string): () => void {
  const notifyResize = mockResizeObserverDeliveries();
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(20);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(20);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(
    function scrollWidth(this: HTMLElement) {
      return this.textContent === text &&
        (this.tagName === "SPAN" || this.tagName === "DIV")
        ? 240
        : 100;
    },
  );
  return notifyResize;
}

function mockContinuationSensitiveOverflow(): () => void {
  const notifyResize = mockResizeObserverDeliveries();
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(20);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(20);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    function clientWidth(this: HTMLElement) {
      const continuation = Array.from(this.parentElement?.children ?? []).find(
        (child) => child.textContent === "...",
      );
      return continuation ? 90 : 100;
    },
  );
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(100);

  return notifyResize;
}

describe("GeneratedConversationMessage markdown body", () => {
  it("renders the source as a thread pill with title mentions resolved to display text", () => {
    const { container } = renderAgentMessage(AGENT_BODY, {
      senderThreadTitle:
        "Ask @thread:thr_target. Review @docs/foo.test.ts. Keep @owner/repo literal",
    });

    const sourcePill = container.querySelector(
      '[data-prompt-mention-serialized-text="@thread:thr_agent"]',
    );
    expect(sourcePill).not.toBeNull();
    expect(sourcePill?.textContent).toBe(
      "Ask thr_target. Review foo.test.ts. Keep @owner/repo literal",
    );
    expect(screen.queryByText(/@thread:thr_target/u)).toBeNull();
    expect(sourcePill?.className).toContain("prompt-mention-pill");
    expect(sourcePill?.querySelector('[data-icon="UserRound"]')).not.toBeNull();
    expect(sourcePill?.querySelector('[data-icon="MessageSquare"]')).toBeNull();
    expect(sourcePill?.tagName).toBe("A");
    expect(sourcePill?.getAttribute("href")).toBe("/threads/thr_agent");
  });

  it("renders prose and exact inline-code raw ids as linked pills when collapsed and expanded", () => {
    const { container } = renderAgentMessage(RAW_THREAD_BODY);
    const toggle = screen.getByRole("button", {
      name: /Message from Worker/u,
    });

    const collapsedLinks = screen.getAllByRole("link", {
      name: "Raw agent mention target",
    });
    expect(collapsedLinks).toHaveLength(2);
    expect(
      collapsedLinks.every(
        (link) =>
          link.getAttribute("href") ===
          `/projects/proj_target/threads/${RAW_THREAD_ID}`,
      ),
    ).toBe(true);
    expect(container.querySelector("code")).toBeNull();

    fireEvent.click(toggle);

    const expandedLinks = screen.getAllByRole("link", {
      name: "Raw agent mention target",
    });
    expect(expandedLinks).toHaveLength(2);
    expect(
      expandedLinks.every(
        (link) =>
          link.getAttribute("href") ===
          `/projects/proj_target/threads/${RAW_THREAD_ID}`,
      ),
    ).toBe(true);
    expect(container.querySelector("code")).toBeNull();
  });

  it("bounds a long single-line preview and reveals the complete body after expansion", () => {
    const visiblePrefix = "VISIBLE_GENERATED_PREFIX";
    const hiddenTail = "FULL_GENERATED_MESSAGE_TAIL";
    const text = `${visiblePrefix} ${"x".repeat(
      GENERATED_MESSAGE_COLLAPSED_PREVIEW_CHAR_CAP,
    )} ${hiddenTail}`;

    const preview = generatedConversationCollapsedPreview(text);
    expect(preview.wasCapped).toBe(true);
    expect(preview.text.length).toBeLessThanOrEqual(
      GENERATED_MESSAGE_COLLAPSED_PREVIEW_CHAR_CAP,
    );

    renderAgentMessage(text);

    expect(screen.getByText(visiblePrefix)).toBeTruthy();
    expect(screen.queryByText(hiddenTail)).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: /Message from Worker/u }),
    );

    expect(screen.getByText(new RegExp(hiddenTail, "u"))).toBeTruthy();
  });

  it("keeps complete structured and raw thread mentions in a capped preview", () => {
    const pathToken = "path:src/safe-prefix.ts";
    const prefix = `Use ${pathToken} with ${RAW_THREAD_ID}. `;
    const text = `${prefix}${"tail ".repeat(900)}HIDDEN`;
    const pathStart = text.indexOf(pathToken);

    const { container } = renderAgentMessage(text, {
      mentions: [
        {
          start: pathStart,
          end: pathStart + pathToken.length,
          resource: {
            kind: "path",
            source: "workspace",
            entryKind: "file",
            path: "src/safe-prefix.ts",
            label: "safe-prefix.ts",
          },
        },
      ],
    });

    expect(
      container.querySelector(
        '[data-prompt-mention-serialized-text="path:src/safe-prefix.ts"]',
      ),
    ).not.toBeNull();
    expect(
      screen.getByRole("link", { name: "Raw agent mention target" }),
    ).toBeTruthy();
  });

  it("omits an offset mention crossing the collapsed cap and restores it after expansion", () => {
    const crossingToken = "path:src/crossing-boundary.ts";
    const prefix = "x ".repeat(
      (GENERATED_MESSAGE_COLLAPSED_PREVIEW_CHAR_CAP - 6) / 2,
    );
    const text = `${prefix}${crossingToken} after`;
    const mentionStart = text.indexOf(crossingToken);
    const { container } = renderAgentMessage(text, {
      mentions: [
        {
          start: mentionStart,
          end: mentionStart + crossingToken.length,
          resource: {
            kind: "path",
            source: "workspace",
            entryKind: "file",
            path: "src/crossing-boundary.ts",
            label: "crossing-boundary.ts",
          },
        },
      ],
    });

    expect(
      container.querySelector(
        '[data-prompt-mention-serialized-text="path:src/crossing-boundary.ts"]',
      ),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: /Message from Worker/u }),
    );

    expect(
      container.querySelector(
        '[data-prompt-mention-serialized-text="path:src/crossing-boundary.ts"]',
      ),
    ).not.toBeNull();
  });

  it("keeps a raw thread id literal when its inline-code span crosses the collapsed cap", () => {
    const text = `Before \`${RAW_THREAD_ID} ${"code ".repeat(900)}END\` after`;
    const { container } = renderAgentMessage(text);

    expect(container.querySelector("code")?.textContent).toContain(
      RAW_THREAD_ID,
    );
    expect(
      screen.queryByRole("link", { name: "Raw agent mention target" }),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: /Message from Worker/u }),
    );

    expect(container.querySelector("code")?.textContent).toContain(
      RAW_THREAD_ID,
    );
    expect(
      screen.queryByRole("link", { name: "Raw agent mention target" }),
    ).toBeNull();
  });

  it("does not close a capped mixed code span into an exact raw-id pill", () => {
    const prefix = "x".repeat(
      GENERATED_MESSAGE_COLLAPSED_PREVIEW_CHAR_CAP - RAW_THREAD_ID.length - 1,
    );
    const text = `${prefix}\`${RAW_THREAD_ID} remains mixed\` tail`;
    const { container } = renderAgentMessage(text);

    expect(
      screen.queryByRole("link", { name: "Raw agent mention target" }),
    ).toBeNull();
    expect(container.querySelector("code")).toBeNull();
    expect(container.textContent).toContain(`\`${RAW_THREAD_ID}`);

    fireEvent.click(
      screen.getByRole("button", { name: /Message from Worker/u }),
    );

    expect(
      screen.queryByRole("link", { name: "Raw agent mention target" }),
    ).toBeNull();
    expect(container.querySelector("code")?.textContent).toBe(
      `${RAW_THREAD_ID} remains mixed`,
    );
  });

  it("does not close a first-line mixed code span into an exact raw-id pill", () => {
    const text = `\`${RAW_THREAD_ID}\nremains mixed\``;
    const { container } = renderAgentMessage(text);

    expect(
      screen.queryByRole("link", { name: "Raw agent mention target" }),
    ).toBeNull();
    expect(container.querySelector("code")).toBeNull();
    expect(container.textContent).toContain(`\`${RAW_THREAD_ID}`);

    fireEvent.click(
      screen.getByRole("button", { name: /Message from Worker/u }),
    );

    expect(
      screen.queryByRole("link", { name: "Raw agent mention target" }),
    ).toBeNull();
    expect(container.querySelector("code")?.textContent).toBe(
      `${RAW_THREAD_ID} remains mixed`,
    );
  });

  it("does not mount remote Markdown images for ordinary agent messages", () => {
    const { container } = renderAgentMessage(
      "![Remote diagram](https://example.com/private.png)\nExpanded details",
    );

    expect(container.querySelector("img, source")).toBeNull();
    expect(screen.getByText("[Image: Remote diagram]")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: /Message from Worker/u }),
    );

    expect(container.querySelector("img, source")).toBeNull();
    expect(screen.getByText("[Image: Remote diagram]")).toBeTruthy();
  });

  it("does not execute Mermaid diagrams in ordinary agent messages", () => {
    const source = [
      "```mermaid",
      "architecture-beta",
      'service tracker(image: "https://example.com/private.png")',
      "```",
    ].join("\n");
    const { container } = renderAgentMessage(source);

    fireEvent.click(
      screen.getByRole("button", { name: /Message from Worker/u }),
    );

    expect(container.querySelector("pre code")?.textContent).toContain(
      "https://example.com/private.png",
    );
    expect(screen.getByText("mermaid")).not.toBeNull();
    expect(screen.queryByText("Rendering diagram...")).toBeNull();
    expect(screen.queryByRole("img", { name: "Mermaid diagram" })).toBeNull();
  });

  it("expands a one-line agent message when its preview text overflows", () => {
    const notifyResize = mockInnerPreviewTextOverflow(
      OVERFLOWING_ONE_LINE_AGENT_BODY,
    );
    renderAgentMessage(OVERFLOWING_ONE_LINE_AGENT_BODY);
    notifyResize();

    const toggle = screen.getByRole("button", { name: /Message from Worker/u });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByText("...").className).toContain("invisible");

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(OVERFLOWING_ONE_LINE_AGENT_BODY)).toBeTruthy();
  });

  it("keeps Markdown images enabled for plugin side chats", () => {
    const { container } = renderAgentMessage(
      "![Side-chat diagram](https://example.com/side-chat.png)\nDetails",
      { senderIsPluginSideChat: true },
    );

    expect(
      container.querySelector('img[alt="Side-chat diagram"]'),
    ).not.toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: /Message from side chat/u }),
    );

    expect(
      container.querySelector('img[alt="Side-chat diagram"]'),
    ).not.toBeNull();
  });

  it("opens a side-chat sender in the plugin panel instead of linking it", () => {
    const openPanel = vi.fn();
    const { container } = renderAgentMessage("Handed back.", {
      senderIsPluginSideChat: true,
      onTitleAction: (action) =>
        action.kind === "open-plugin-side-chat" ? openPanel : null,
    });

    const sourcePill = container.querySelector(
      '[data-prompt-mention-serialized-text="@thread:thr_agent"]',
    );
    expect(sourcePill?.tagName).not.toBe("A");
    fireEvent.click(sourcePill as Element);
    expect(openPanel).toHaveBeenCalledOnce();
  });
});

describe("GeneratedConversationMessage markdown body (system)", () => {
  it("keeps the continuation width stable when it makes the preview overflow", () => {
    const notifyResize = mockContinuationSensitiveOverflow();
    renderChildCompleted();
    notifyResize();

    const continuation = screen.getByText("...");
    expect(continuation.className).toContain("invisible");

    notifyResize();
    notifyResize();

    expect(screen.getByText("...")).toBe(continuation);
    expect(continuation.className).toContain("invisible");
  });

  it("keeps Markdown images enabled for system messages", () => {
    const { container } = renderChildCompleted(
      "![System diagram](https://example.com/system.png)\nDetails",
    );

    expect(container.querySelector('img[alt="System diagram"]')).not.toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: /Rebuild comments finished/u }),
    );

    expect(container.querySelector('img[alt="System diagram"]')).not.toBeNull();
  });
});

describe("compact agent message sender", () => {
  const senderThreadTitle = "BB-3 Fix the login redirect loop on Safari";

  function compactHeader(line: string): HTMLElement {
    return screen.getByRole("button", {
      name: `Message from ${senderThreadTitle}: ${line}`,
    });
  }

  it("leaves out the sender when the report starts with the sender's own task key", () => {
    renderAgentMessage("[tasks] BB-3 Final: ready to merge", {
      compact: true,
      senderThreadTitle,
    });

    const header = compactHeader("[tasks] BB-3 Final: ready to merge");
    expect(header.textContent).toBe("[tasks] BB-3 Final: ready to merge");
  });

  it.each([
    [
      "a mention of another task's thread",
      `@thread:${RAW_THREAD_ID} has the fix`,
      "Raw agent mention target has the fix",
    ],
    ["a key-shaped word", "UTF-8 decoding is fixed", "UTF-8 decoding is fixed"],
    [
      "another task's key",
      "[tasks] BB-7 Final: ready",
      "[tasks] BB-7 Final: ready",
    ],
  ])("shows the sender when the line starts with %s", (_case, text, line) => {
    const start = text.indexOf("@thread:");
    renderAgentMessage(text, {
      compact: true,
      senderThreadTitle,
      mentions:
        start < 0
          ? []
          : [
              {
                start,
                end: start + `@thread:${RAW_THREAD_ID}`.length,
                resource: {
                  kind: "thread",
                  threadId: RAW_THREAD_ID,
                  label: "Raw agent mention target",
                },
              },
            ],
    });

    const header = compactHeader(line);
    expect(header.textContent).toBe(`${senderThreadTitle}:${line}`);
  });

  it("shows the first prose line when the report opens with a code fence", () => {
    renderAgentMessage("```diff\n- old\n+ new\n```\nPatched the parser", {
      compact: true,
      senderThreadTitle,
    });

    expect(compactHeader("Patched the parser")).toBeTruthy();
  });
});
