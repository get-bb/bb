// @vitest-environment jsdom

import { LazyMarkdownHtml } from "@/components/ui/lazy-markdown-html";
import { highlightMarkdownCode } from "@/components/ui/markdown-code-highlight";
import { TestQueryClientProvider } from "@/test/queryClientTestHarness";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginMessageDirectiveProps } from "@get-bb/plugin-sdk";
import { MemoryRouter } from "react-router-dom";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import {
  buildMessageDirectiveRegistry,
  MessageDirectiveRegistryProvider,
} from "@/components/ui/markdown-message-directives";
import { ThreadTitleMentionResourcesProvider } from "@/components/thread/ThreadTitleMentions";
import { makeThreadListEntry } from "@bb/test-helpers/domain-fixtures";
import type { ThreadTimelineLocalFileLinkHandler } from "./types";
import { ConversationMessageContent } from "./ConversationMessageContent";
import { experimental_makeActionContext } from "@get-bb/plugin-sdk/testing";
import { buildMessageActions } from "@/lib/plugin-message-actions";
import { CORE_MESSAGE_ACTION_SLOTS } from "@/lib/message-action-surface";
import { ThreadTimelineNavigationProvider } from "./ThreadTimelineNavigationContext";

const mentionedThread = makeThreadListEntry({
  id: "thr_mentioned",
  title: "Related thread",
});

function Directive(props: PluginMessageDirectiveProps) {
  return (
    <div
      data-testid="directive"
      data-source={props.source}
      data-file={props.attributes.file}
    />
  );
}

const registry = buildMessageDirectiveRegistry(
  [{ id: "inline-vis", pluginId: "test", generation: 1, component: Directive }],
  {
    unclaimed: "literal",
    picks: {},
    boot: { bbPluginIds: new Set(), settledOnce: true },
  },
);

function coreActions(text: string, streaming: boolean) {
  return buildMessageActions({
    slots: CORE_MESSAGE_ACTION_SLOTS,
    data: new Map(),
    target: {
      message: {
        id: "msg_stream",
        threadId: "thr_stream",
        role: "assistant",
        text,
        sourceSeqEnd: 1,
        experimental_messageSeq: 1,
        experimental_settled: !streaming,
        experimental_attachments: [],
        experimental_imageUrls: [],
      },
      requestEdit: null,
    },
    composerHost: null,
    actionContext: () => experimental_makeActionContext(),
  });
}

function assistant(
  text: string,
  streaming = true,
  onOpenLocalFileLink?: ThreadTimelineLocalFileLinkHandler,
  showActions = false,
) {
  const message = (
    <ConversationMessageContent
      role="assistant"
      attachments={null}
      id="msg_stream"
      threadId="thr_stream"
      turnId="turn_stream"
      streaming={streaming}
      showActions={showActions}
      actions={showActions ? coreActions(text, streaming) : undefined}
      mobileActionDisplay="inline"
      text={text}
      timestamp={0}
    />
  );
  return (
    <MemoryRouter>
      <RouteNavigationProvider>
        <ThreadTitleMentionResourcesProvider
          sectionNamesById={new Map()}
          projectNamesById={new Map()}
          threadById={new Map([[mentionedThread.id, mentionedThread]])}
        >
          <MessageDirectiveRegistryProvider registry={registry}>
            {onOpenLocalFileLink === undefined ? (
              message
            ) : (
              <ThreadTimelineNavigationProvider
                environmentId={null}
                hostId={null}
                onOpenLocalFileLink={onOpenLocalFileLink}
                resolveMentionLink={() => null}
                threadId="thr_stream"
                workspaceRootPath={undefined}
              >
                {message}
              </ThreadTimelineNavigationProvider>
            )}
          </MessageDirectiveRegistryProvider>
        </ThreadTitleMentionResourcesProvider>
      </RouteNavigationProvider>
    </MemoryRouter>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("assistant streaming Markdown rendering", () => {
  it("opens a completed Codex output citation while streaming and after settling", () => {
    const open = vi.fn(() => true);
    const path = "/workspace/output/pdf/First-Principles-Thinking-ZH-CN.pdf";
    const text = `已完成简体中文版。\n\n:codex-file-citation{path="${path}" purpose="output"}`;
    const view = render(assistant(text.slice(0, -1), true, open), {
      wrapper: TestQueryClientProvider,
    });
    expect(screen.queryByRole("link")).toBeNull();
    for (const streaming of [true, false]) {
      view.rerender(assistant(text, streaming, open));
      expect(view.container.textContent).not.toContain(":codex-file-citation");
      fireEvent.click(
        screen.getByRole("link", {
          name: "First-Principles-Thinking-ZH-CN.pdf",
        }),
      );
      expect(open).toHaveBeenCalledExactlyOnceWith({
        path,
        lineRange: null,
        openTargetId: null,
      });
      open.mockClear();
    }
  });

  it("routes inline Codex sources alongside HTML without changing the file name", async () => {
    const open = vi.fn(() => true);
    const path = "/workspace/Notes 100%20中文.pdf";
    render(
      assistant(
        `Read :codex-file-citation{path="${path}" purpose="source"} <em>today</em>.`,
        false,
        open,
      ),
      {
        wrapper: TestQueryClientProvider,
      },
    );
    await screen.findByText("today");
    fireEvent.click(screen.getByRole("link", { name: "Notes 100%20中文.pdf" }));
    expect(open).toHaveBeenCalledExactlyOnceWith({
      path,
      lineRange: null,
      openTargetId: null,
    });
  });

  it("leaves code examples, invalid citations and existing link labels alone", () => {
    const citation = ':codex-file-citation{path="/a.pdf" purpose="source"}';
    const text = [
      `\`${citation}\``,
      `~~~text\n${citation}\n~~~`,
      citation.replace("/a.pdf", "https://example.org/a.pdf"),
      citation.replace("source", "unknown"),
      `[**${citation}**](https://example.org)`,
    ].join("\n\n");
    const view = render(
      assistant(
        text,
        false,
        vi.fn(() => true),
      ),
      {
        wrapper: TestQueryClientProvider,
      },
    );
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("link").getAttribute("href")).toBe(
      "https://example.org",
    );
    expect(
      view.container.textContent?.match(/:codex-file-citation/g),
    ).toHaveLength(5);
  });

  it.each([
    ["**Live bold and `live code", ["strong"]],
    ["__Live bold and `live code", ["strong"]],
    ["*Live italic and `live code", ["em"]],
    ["_Live italic and `live code", ["em"]],
    ["***Live bold italic and `live code", ["strong", "em"]],
  ])(
    "keeps repaired inline code inside outer emphasis: %s",
    (source, outer) => {
      const view = render(assistant(source), {
        wrapper: TestQueryClientProvider,
      });
      for (const selector of outer) {
        expect(
          view.container.querySelector(`${selector} code`)?.textContent,
        ).toBe("live code");
      }
      expect(view.container.textContent).not.toMatch(/[*_]/u);
    },
  );

  it("shows incomplete links as text and mounts links only after their destination completes", () => {
    const view = render(assistant("Read [the docs](https://example"), {
      wrapper: TestQueryClientProvider,
    });
    expect(screen.queryByRole("link")).toBeNull();
    expect(view.container.textContent).toContain("Read the docs");
    expect(view.container.textContent).not.toContain("https://example");

    view.rerender(assistant("Read [the docs](https://example.com)"));
    expect(
      screen.getByRole("link", { name: "the docs" }).getAttribute("href"),
    ).toBe("https://example.com");
  });

  it("does not load an incomplete image and loads the completed local image", () => {
    const view = render(assistant("Image ![preview](/workspace/preview"), {
      wrapper: TestQueryClientProvider,
    });
    expect(screen.queryByRole("img")).toBeNull();
    expect(view.container.textContent).not.toContain("![preview]");

    view.rerender(assistant("Image ![preview](/workspace/preview.png)"));
    expect(
      screen.getByRole("img", { name: "preview" }).getAttribute("src"),
    ).toBe("/api/v1/threads/thr_stream/host-files/workspace/preview.png");
  });

  it.each([
    "::inline-vis[label",
    '::inline-vis{file="[draft',
    '::inline-vis{file="a__b',
  ])(
    "does not fabricate a directive mount from partial syntax: %s",
    (source) => {
      const view = render(assistant(source), {
        wrapper: TestQueryClientProvider,
      });
      expect(screen.queryByTestId("directive")).toBeNull();
      expect(view.container.textContent).toContain(source);
    },
  );

  it("preserves complete directive source and attributes while the following prose streams", () => {
    const source = '::inline-vis{file="[draft]_a__b.html"}';
    const view = render(assistant(source), {
      wrapper: TestQueryClientProvider,
    });
    expect(screen.getByTestId("directive").getAttribute("data-source")).toBe(
      source,
    );
    expect(screen.getByTestId("directive").getAttribute("data-file")).toBe(
      "[draft]_a__b.html",
    );

    view.rerender(assistant(source + "\n\nA paragraph.\n\n**Live bold"));
    expect(screen.getAllByTestId("directive")).toHaveLength(1);
    expect(screen.getByTestId("directive").getAttribute("data-source")).toBe(
      source,
    );
    expect(view.container.querySelector("strong")?.textContent).toBe(
      "Live bold",
    );
  });

  it("preserves local-file destinations with spaces and line numbers alongside thread mentions", () => {
    const onOpenLocalFileLink = vi.fn(() => true);
    render(
      assistant(
        "[My file](</workspace/My File.ts:12>) and @thread:thr_mentioned with **live bold",
        true,
        onOpenLocalFileLink,
      ),
      { wrapper: TestQueryClientProvider },
    );
    fireEvent.click(screen.getByRole("link", { name: "My file" }));
    expect(onOpenLocalFileLink).toHaveBeenCalledWith({
      path: "/workspace/My File.ts",
      lineRange: { startLineNumber: 12, endLineNumber: 12 },
      openTargetId: null,
    });
    expect(
      screen.getByRole("link", { name: "Related thread" }).getAttribute("href"),
    ).toBe(`/projects/${mentionedThread.projectId}/threads/thr_mentioned`);
  });

  it("keeps unchanged highlighted tokens as an open fence grows and settles", async () => {
    await LazyMarkdownHtml.preload();
    const prefix = "Intro.\n\n```ts\n";
    const first = "const a = 1;";
    const view = render(assistant(prefix + first + "\n/* open"), {
      wrapper: TestQueryClientProvider,
    });
    const code = view.container.querySelector("pre code");
    const token = code?.querySelector(".sh__line > span");
    if (!code || !token) throw new Error("Expected highlighted code");

    const complete = first + '\n/* open\n\nclosed */\nconst b = "<script>";';
    for (const source of [first + "\n/* open\n\nclosed */", complete]) {
      view.rerender(assistant(prefix + source));
      const expected = document.createElement("code");
      expected.innerHTML = highlightMarkdownCode({
        code: source,
        language: "ts",
      });
      expect(code.innerHTML).toBe(expected.innerHTML);
      expect(code.querySelector(".sh__line > span")).toBe(token);
    }

    view.rerender(assistant(prefix + complete + "\n```", false));
    expect(token.isConnected).toBe(true);
    expect(code.textContent).toBe(complete);
  });

  it("updates changed earlier lines, diff annotations and removed lines", () => {
    const view = render(assistant("```diff\n-old\n+new\n context"), {
      wrapper: TestQueryClientProvider,
    });
    view.rerender(assistant("```diff\n+edited\n-gone"));
    const expected = document.createElement("code");
    expected.innerHTML = highlightMarkdownCode({
      code: "+edited\n-gone",
      language: "diff",
    });
    expect(view.container.querySelector("pre code")?.innerHTML).toBe(
      expected.innerHTML,
    );
  });

  it("settled code block DOM survives boundary advances", () => {
    const source = "Intro.\n\n```ts\nconst a = 1;\n```\n\nA.\n\nB";
    const view = render(assistant(source), {
      wrapper: TestQueryClientProvider,
    });
    const markdownPreviewParagraphs = () =>
      Array.from(
        view.container.querySelectorAll("[data-markdown-preview]"),
        (preview) =>
          Array.from(preview.querySelectorAll("p"), (p) => p.textContent),
      );
    expect(markdownPreviewParagraphs()).toEqual([["Intro.", "A.", "B"]]);
    const line = view.container.querySelector("pre code span.sh__line");
    const code = line?.closest("code");
    if (!line || !code) {
      throw new Error("Expected a highlighted settled code block");
    }
    const observer = new MutationObserver(() => {});
    observer.observe(code, {
      characterData: true,
      childList: true,
      subtree: true,
    });

    view.rerender(assistant(`${source}\n\nC.\n\nD`));

    const mutations = observer.takeRecords();
    observer.disconnect();
    expect(markdownPreviewParagraphs()).toEqual([
      ["Intro.", "A.", "B", "C.", "D"],
    ]);
    expect(mutations).toHaveLength(0);
    expect(line.isConnected).toBe(true);
  });

  it("copies original message text while the rendered tail is repaired", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const source = "**Original source";
    const view = render(assistant(source, true, undefined, true), {
      wrapper: TestQueryClientProvider,
    });
    expect(view.container.querySelector("strong")?.textContent).toBe(
      "Original source",
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(source));
  });
});
