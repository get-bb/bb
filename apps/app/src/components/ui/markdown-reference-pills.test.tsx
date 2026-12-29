// @vitest-environment jsdom

import { cleanup, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import { makeThreadListEntry } from "@bb/test-helpers/domain-fixtures";
import { ThreadTitleMentionResourcesProvider } from "@/components/mentions/ThreadTitleMentions";
import { getProjectComposeRoutePath } from "@/lib/route-paths";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { RouteNavigationProvider } from "./app-route-anchor";
import type { MarkdownMessageDirectives } from "./markdown-message-directives";
import { MarkdownPreview } from "./markdown-preview";

const threadId = "thr_2222222223";
const projectId = "proj_2222222224";
const threadPath = `/projects/${projectId}/threads/${threadId}`;
const threadOptions = { mentions: [], preserveSoftBreaks: true };
const directives: MarkdownMessageDirectives = {
  registry: { directives: new Map(), unclaimed: "literal" },
  message: { id: "msg_example", threadId, turnId: "turn_example", projectId },
  openWorkspaceFile: null,
};

function renderReference(markdown: string) {
  const { wrapper } = createQueryClientTestHarness();
  return render(
    <MemoryRouter>
      <RouteNavigationProvider>
        <ThreadTitleMentionResourcesProvider
          sectionNamesById={new Map()}
          projectNamesById={
            new Map([
              [projectId, "Test project"],
              ["proj_personal", "Personal"],
            ])
          }
          threadById={
            new Map([
              [
                threadId,
                makeThreadListEntry({
                  id: threadId,
                  projectId,
                  title: "Test thread",
                  titleFallback: "Test thread",
                }),
              ],
            ])
          }
        >
          <MarkdownPreview
            allowHtml
            content={markdown}
            threadMentions={threadOptions}
            messageDirectives={directives}
          />
        </ThreadTitleMentionResourcesProvider>
      </RouteNavigationProvider>
    </MemoryRouter>,
    { wrapper },
  ).container;
}

afterEach(cleanup);

describe("Markdown resource references", () => {
  it.each([
    ["full thread in code", `Follow (\`@thread:${threadId}\`).`, threadPath],
    [
      "full message in code",
      `Follow \`@thread:${threadId}#msg=7\`.`,
      `${threadPath}#msg=7`,
    ],
    [
      "short message in code",
      `Follow \`@${threadId}#msg=8\`.`,
      `${threadPath}#msg=8`,
    ],
    ["short thread in prose", `Follow (@${threadId}), please.`, threadPath],
    [
      "short message in prose",
      `Follow (@${threadId}#msg=9), please.`,
      `${threadPath}#msg=9`,
    ],
    ["bare thread in code (control)", `Follow \`${threadId}\`.`, threadPath],
    [
      "full thread in a table (control)",
      `| Next |\n| --- |\n| **Review** (@thread:${threadId}) |`,
      threadPath,
    ],
  ])("links %s", (_label, markdown, path) => {
    const container = renderReference(markdown);
    expect(
      container.querySelector("a")?.getAttribute("href") ??
        container.textContent,
    ).toBe(path);
    expect(container.querySelector("code")).toBeNull();
    expect(container.textContent).not.toContain("#msg=");
  });

  it.each([
    [
      "full project in prose",
      `Switch to (@project:${projectId}), please.`,
      "Test project",
      projectId,
    ],
    [
      "full project in code",
      `Switch to \`@project:${projectId}\`.`,
      "Test project",
      projectId,
    ],
    [
      "short project in prose",
      `Switch to @${projectId}.`,
      "Test project",
      projectId,
    ],
    [
      "short personal project in code",
      "Switch to `@proj_personal`.",
      "Personal",
      "proj_personal",
    ],
  ])("links %s", (_label, markdown, name, target) => {
    const container = renderReference(markdown);
    const link = container.querySelector("a");
    expect(link?.textContent ?? container.textContent).toBe(name);
    expect(link?.getAttribute("href")).toBe(getProjectComposeRoutePath(target));
  });

  it("keeps both resource routes after HTML sanitization", async () => {
    const container = renderReference(
      `<kbd>Next</kbd> @thread:${threadId}#msg=10 and @project:${projectId}.`,
    );
    await waitFor(() => expect(container.querySelector("kbd")).not.toBeNull());
    expect(
      Array.from(container.querySelectorAll("a"), (link) =>
        link.getAttribute("href"),
      ),
    ).toEqual([`${threadPath}#msg=10`, getProjectComposeRoutePath(projectId)]);
  });

  it("links unknown projects only when the mention is explicit", () => {
    const container = renderReference(
      "Try @proj_2222222225, `@proj_2222222226` or @project:proj_2222222227.",
    );
    expect(
      Array.from(container.querySelectorAll("a"), (link) => [
        link.textContent,
        link.getAttribute("href"),
      ]),
    ).toEqual([
      ["proj_2222222227", getProjectComposeRoutePath("proj_2222222227")],
    ]);
    expect(container.textContent).toContain("Try @proj_2222222225,");
    expect(container.querySelector("code")?.textContent).toBe(
      "@proj_2222222226",
    );
  });

  it("leaves mixed code and authored link labels alone", () => {
    const container = renderReference(
      `Use \`show @thread:${threadId}\` or [\`@thread:${threadId}\`](/docs).`,
    );
    expect(container.querySelectorAll("code")).toHaveLength(2);
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/docs");
  });
});
