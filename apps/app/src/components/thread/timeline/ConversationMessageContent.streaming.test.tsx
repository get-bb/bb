// @vitest-environment jsdom

import { TestQueryClientProvider } from "@/test/queryClientTestHarness";
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { ConversationMessageContent } from "./ConversationMessageContent";

const markdownRenders = vi.hoisted(() => [] as string[]);
vi.mock("react-markdown", () => ({
  default: ({ children }: { children: string }) => {
    markdownRenders.push(children);
    return <div data-markdown-document="">{children}</div>;
  },
  defaultUrlTransform: (url: string) => url,
}));

function renderAssistantMessage(text: string, streaming: boolean) {
  const element = (
    <MemoryRouter>
      <RouteNavigationProvider>
        <ConversationMessageContent
          role="assistant"
          attachments={null}
          id="msg_stream"
          threadId="thr_stream"
          turnId="turn_stream"
          showActions={false}
          mobileActionDisplay="overflow"
          streaming={streaming}
          text={text}
          timestamp={0}
        />
      </RouteNavigationProvider>
    </MemoryRouter>
  );
  const view = render(element, { wrapper: TestQueryClientProvider });
  return {
    view,
    update: (nextText: string, nextStreaming: boolean) =>
      view.rerender(
        <MemoryRouter>
          <RouteNavigationProvider>
            <ConversationMessageContent
              role="assistant"
              attachments={null}
              id="msg_stream"
              threadId="thr_stream"
              turnId="turn_stream"
              showActions={false}
              mobileActionDisplay="overflow"
              streaming={nextStreaming}
              text={nextText}
              timestamp={0}
            />
          </RouteNavigationProvider>
        </MemoryRouter>,
      ),
  };
}

function documents(container: HTMLElement): string[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>("[data-markdown-preview]"),
    (preview) =>
      Array.from(
        preview.querySelectorAll<HTMLElement>("[data-markdown-document]"),
        (node) => node.textContent ?? "",
      ).join(""),
  );
}

beforeEach(() => {
  markdownRenders.length = 0;
});

afterEach(cleanup);

function pieceNode(container: HTMLElement, text: string): HTMLElement {
  const node = Array.from(
    container.querySelectorAll<HTMLElement>("[data-markdown-document]"),
  ).find((element) => element.textContent === text);
  if (node === undefined) {
    throw new Error(`no rendered piece ${JSON.stringify(text)}`);
  }
  return node;
}

describe("ConversationMessageContent streaming", () => {
  it("re-parses only the live tail and keeps finished blocks' nodes while the reply streams and completes", () => {
    const { view, update } = renderAssistantMessage(
      "Para one.\n\nPara two.\n\nPara th",
      true,
    );
    expect(documents(view.container)).toEqual([
      "Para one.\n\nPara two.\n\nPara th",
    ]);

    update("Para one.\n\nPara two.\n\nPara three", true);
    const paraOne = pieceNode(view.container, "Para one.\n\n");
    const paraTwo = pieceNode(view.container, "Para two.\n\n");

    markdownRenders.length = 0;
    update("Para one.\n\nPara two.\n\nPara three!", true);
    expect(markdownRenders).toEqual(["Para three!"]);

    markdownRenders.length = 0;
    update("Para one.\n\nPara two.\n\nPara three.\n\nPara four", true);
    expect(markdownRenders).toEqual(["Para three.\n\n", "Para four"]);
    expect(documents(view.container)).toEqual([
      "Para one.\n\nPara two.\n\nPara three.\n\nPara four",
    ]);
    expect(pieceNode(view.container, "Para one.\n\n")).toBe(paraOne);
    expect(pieceNode(view.container, "Para two.\n\n")).toBe(paraTwo);
    const paraThree = pieceNode(view.container, "Para three.\n\n");

    markdownRenders.length = 0;
    update("Para one.\n\nPara two.\n\nPara three.\n\nPara four.", false);
    expect(markdownRenders).toEqual(["Para four."]);
    expect(documents(view.container)).toEqual([
      "Para one.\n\nPara two.\n\nPara three.\n\nPara four.",
    ]);
    expect(pieceNode(view.container, "Para two.\n\n")).toBe(paraTwo);
    expect(pieceNode(view.container, "Para three.\n\n")).toBe(paraThree);
  });
});
