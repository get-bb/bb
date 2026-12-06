// @vitest-environment jsdom

import { TestQueryClientProvider } from "@/test/queryClientTestHarness";
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { PromptMentionResource, PromptTextMention } from "@bb/domain";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { MarkdownPreview } from "@/components/ui/markdown-preview";
import { setPreferredTheme } from "@/hooks/useTheme";

function markdownTree(node: ReactNode) {
  return (
    <MemoryRouter>
      <RouteNavigationProvider>{node}</RouteNavigationProvider>
    </MemoryRouter>
  );
}

function renderMarkdown(node: ReactNode) {
  return render(markdownTree(node), { wrapper: TestQueryClientProvider });
}

const THREAD_RESOURCE: PromptMentionResource = {
  kind: "thread",
  threadId: "thr_child",
  projectId: "proj_target",
  label: "Rebuild comments",
};

function mentionAt(
  text: string,
  token: string,
  resource: PromptMentionResource,
): PromptTextMention {
  const start = text.indexOf(token);
  if (start < 0) {
    throw new Error(`token ${token} not found in ${text}`);
  }
  return { start, end: start + token.length, resource };
}

afterEach(() => {
  cleanup();
  setPreferredTheme("system");
});

describe("MarkdownPreview prompt mentions", () => {
  it("links an offset-backed thread mention through its own project", () => {
    const text = "See @thread:thr_child for the report.";
    renderMarkdown(
      <MarkdownPreview
        content={text}
        promptMentions={{
          mentions: [mentionAt(text, "@thread:thr_child", THREAD_RESOURCE)],
        }}
      />,
    );

    const pill = screen.getByText("Rebuild comments").closest("a");
    expect(pill).not.toBeNull();
    expect(pill?.getAttribute("href")).toBe(
      "/projects/proj_target/threads/thr_child",
    );
  });
});
