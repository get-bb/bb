// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ExperimentalCodeFenceRendererProps,
  MarkdownProps,
  PluginMessageDirectiveMessage,
  PluginMessageDirectiveProps,
} from "@get-bb/plugin-sdk";
import { LazyPluginMarkdown } from "@/components/plugin/lazy-plugin-renderers";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import { ThreadTimelineNavigationProvider } from "@/components/thread/timeline/ThreadTimelineNavigationContext";
import { AppNavigationHostProvider } from "@/lib/app-navigation-host";
import { LazyMarkdownHtml } from "@/components/ui/lazy-markdown-html";
import { pluginSdkAppImplementation } from "@/lib/plugin-sdk-app-impl";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";

await Promise.all([LazyMarkdownHtml.preload(), LazyPluginMarkdown.preload()]);

const MESSAGE: PluginMessageDirectiveMessage = {
  id: "thr_bot:41",
  threadId: "thr_bot",
  turnId: "turn_7",
  projectId: "proj_bots",
};

const CONTENT = [
  "The brief is ready.",
  "",
  "```ui",
  'Card("Morning brief", [])',
  "```",
  "",
  '::task{id="ptask_1"}',
].join("\n");

function UiFence(props: ExperimentalCodeFenceRendererProps) {
  return (
    <div
      data-testid="ui-fence"
      data-code={props.code}
      data-status={props.status}
      data-message-id={props.message.id}
      data-thread-id={props.message.threadId}
    />
  );
}

function TaskChip(props: PluginMessageDirectiveProps) {
  return (
    <span
      data-testid="task-chip"
      data-task-id={props.attributes.id ?? ""}
      data-thread-id={props.message.threadId}
      data-turn-id={props.message.turnId ?? ""}
      data-project-id={props.message.projectId ?? ""}
      data-can-open-workspace-file={String(props.openWorkspaceFile !== null)}
    />
  );
}

function renderMarkdown(props: MarkdownProps) {
  const Markdown = pluginSdkAppImplementation.Markdown;
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <Markdown {...props} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  setPluginSlotRegistrations(
    "demo",
    makePluginRegistrationSet({
      codeFenceRenderers: [
        { id: "generative-ui", languages: ["ui"], component: UiFence },
      ],
      messageDirectives: [{ id: "task", component: TaskChip }],
    }),
  );
});

afterEach(() => {
  cleanup();
  resetAllCrashedPluginSlotsForTest();
  resetPluginSlotStoreForTest();
  vi.restoreAllMocks();
});

describe("plugin SDK Markdown with experimental_message", () => {
  it("renders registered code fences and directives as the timeline does", () => {
    const view = renderMarkdown({
      content: CONTENT,
      experimental_message: MESSAGE,
    });

    const fence = screen.getByTestId("ui-fence");
    expect(fence.getAttribute("data-code")).toBe('Card("Morning brief", [])');
    expect(fence.getAttribute("data-status")).toBe("closed");
    expect(fence.getAttribute("data-message-id")).toBe("thr_bot:41");
    expect(fence.getAttribute("data-thread-id")).toBe("thr_bot");
    const chip = screen.getByTestId("task-chip");
    expect(chip.getAttribute("data-task-id")).toBe("ptask_1");
    expect(chip.getAttribute("data-thread-id")).toBe("thr_bot");
    expect(chip.getAttribute("data-turn-id")).toBe("turn_7");
    expect(chip.getAttribute("data-project-id")).toBe("proj_bots");
    expect(chip.getAttribute("data-can-open-workspace-file")).toBe("false");
    expect(view.container.textContent).toContain("The brief is ready.");
    expect(view.container.textContent).not.toContain("::task");
  });

  it("keeps fences as code and directives as source text without a message", () => {
    const view = renderMarkdown({ content: CONTENT });

    expect(screen.queryByTestId("ui-fence")).toBeNull();
    expect(screen.queryByTestId("task-chip")).toBeNull();
    expect(view.container.textContent).toContain('Card("Morning brief", [])');
    expect(view.container.textContent).toContain('::task{id="ptask_1"}');
  });

  it("keeps a code example literal inside a rendered directive", () => {
    const Markdown = pluginSdkAppImplementation.Markdown;
    setPluginSlotRegistrations(
      "examples",
      makePluginRegistrationSet({
        messageDirectives: [
          {
            id: "example",
            component: () => <Markdown content={"```ui\nexample card\n```"} />,
          },
        ],
      }),
    );
    const view = renderMarkdown({
      content: '::example{id="1"}',
      experimental_message: MESSAGE,
    });

    expect(screen.queryByTestId("ui-fence")).toBeNull();
    expect(view.container.querySelector("pre code")?.textContent).toContain(
      "example card",
    );
  });

  it("ignores a message without a thread id", () => {
    renderMarkdown({
      content: CONTENT,
      experimental_message: { ...MESSAGE, threadId: " " },
    });

    expect(screen.queryByTestId("ui-fence")).toBeNull();
    expect(screen.queryByTestId("task-chip")).toBeNull();
  });
});

describe("plugin SDK Markdown with a host document", () => {
  const rootPath = "/skills/example";
  const target = {
    kind: "host",
    hostId: "host_skills",
    path: rootPath + "/refs/guide.md",
  } as const;
  const document = { rootPath, target, threadId: null };

  function renderDocument(
    content: string,
    props: MarkdownProps["experimental_document"],
  ) {
    const Markdown = pluginSdkAppImplementation.Markdown;
    const openFilePreview = vi.fn(() => true);
    const onOpenLocalFileLink = vi.fn(() => true);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <AppNavigationHostProvider capabilities={{ openFilePreview }}>
            <ThreadTimelineNavigationProvider
              environmentId="env_other"
              hostId="host_other"
              resolveLocalFileReference={() => null}
              onOpenLocalFileLink={onOpenLocalFileLink}
              resolveMentionLink={() => null}
              threadId="thr_other"
              workspaceRootPath="/ambient"
            >
              <Markdown content={content} experimental_document={props} />
            </ThreadTimelineNavigationProvider>
          </AppNavigationHostProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    return { openFilePreview, onOpenLocalFileLink };
  }

  it("routes only contained images on the named host, not file links or other media", () => {
    const { openFilePreview, onOpenLocalFileLink } = renderDocument(
      [
        "![relative](../assets/a%20b.png) ![absolute](/skills/example/assets/a%20b.png)",
        "![escape](../../outside.png) ![outside](/skills/example-other/a.png)",
        "![mixed](..%5C..%5Coutside.png)",
        '<video controls title="Clip" src="clip.mp4"></video>',
        "[Sibling](sibling.md) [Outside](/elsewhere/file.md)",
      ].join("\n\n"),
      document,
    );

    for (const name of ["relative", "absolute"]) {
      expect(screen.getByRole("img", { name }).getAttribute("src")).toBe(
        "/api/v1/hosts/host_skills/files/skills/example/assets/a%20b.png",
      );
    }
    for (const [name, src] of [
      ["escape", "../../outside.png"],
      ["outside", "/skills/example-other/a.png"],
      ["mixed", "..%5C..%5Coutside.png"],
    ] as const) {
      expect(screen.getByRole("img", { name }).getAttribute("src")).toBe(src);
    }
    expect(screen.getByLabelText("Clip").getAttribute("src")).toBe("clip.mp4");
    for (const [name, href] of [
      ["Sibling", "sibling.md"],
      ["Outside", "/elsewhere/file.md"],
    ] as const) {
      const link = screen.getByRole("link", { name });
      expect(link.getAttribute("href")).toBe(href);
      fireEvent.click(link);
    }
    expect(onOpenLocalFileLink).not.toHaveBeenCalled();
    expect(openFilePreview).not.toHaveBeenCalled();
  });

  it.each([
    { ...document, target: { ...target, path: "/skills/other/guide.md" } },
    { ...document, target: { ...target, path: "guide.md" } },
    { ...document, rootPath: "skills/example" },
    { ...document, target: { ...target, hostId: "" } },
  ])(
    "does not inherit ambient routing for an invalid host document",
    (invalid) => {
      renderDocument("![chart](/skills/example/chart.png)", invalid);
      expect(
        screen.getByRole("img", { name: "chart" }).getAttribute("src"),
      ).toBe("/skills/example/chart.png");
    },
  );

  it("rejects a thread id paired with a host target", () => {
    // @ts-expect-error JavaScript plugins can pass mismatched document identities.
    renderDocument("![chart](chart.png)", {
      ...document,
      threadId: "thr_other",
    });
    expect(screen.getByRole("img", { name: "chart" }).getAttribute("src")).toBe(
      "chart.png",
    );
  });
});
