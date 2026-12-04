// @vitest-environment jsdom

import { TestQueryClientProvider } from "@/test/queryClientTestHarness";
import { useEffect, useState, type ComponentType } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExperimentalCodeFenceRendererProps } from "@get-bb/plugin-sdk";
import { MemoryRouter } from "react-router-dom";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import { ConversationMessageContent } from "@/components/thread/timeline/ConversationMessageContent";
import { ThreadTimelineRows } from "@/components/thread/timeline/ThreadTimelineRows";
import { conversationRow } from "@/test/fixtures/thread-timeline-rows";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
  type PluginCodeFenceRendererSlot,
} from "@/lib/plugin-slots";
import {
  buildCodeFenceRendererRegistry,
  CodeFenceRendererHost,
  CodeFenceRendererRegistryProvider,
  type CodeFenceRendererRegistry,
} from "./markdown-code-fence-renderers";
import { MarkdownPreview } from "./markdown-preview";
import { resetCodeFenceBoxMemoryForTest } from "./code-fence-box-memory";
import { stubResizeObserverDeliveries } from "@/test/resize-observer-deliveries";
import {
  markPluginFrontendBootStarted,
  markPluginFrontendLoadingDeadlineReached,
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
  setPluginFrontendLoadFailed,
} from "@/lib/plugin-frontend-boot-state";

const SETTLED_BOOT = {
  bbPluginIds: new Set<string>(),
  settledOnce: true,
};

const MESSAGE = {
  id: "msg_1",
  threadId: "thr_1",
  turnId: "turn_1",
  projectId: "proj_1",
} as const;

function UiFence(props: ExperimentalCodeFenceRendererProps) {
  return (
    <div
      data-testid="ui-fence"
      data-code={props.code}
      data-language={props.language}
      data-index={String(props.index)}
      data-status={props.status}
      data-message-id={props.message.id}
      data-thread-id={props.message.threadId}
      data-turn-id={props.message.turnId ?? ""}
      data-project-id={props.message.projectId ?? ""}
    />
  );
}

function slot(
  component: ComponentType<ExperimentalCodeFenceRendererProps>,
  overrides: Partial<PluginCodeFenceRendererSlot> = {},
): PluginCodeFenceRendererSlot {
  return {
    id: "generative-ui",
    pluginId: "demo",
    generation: 1,
    languages: ["ui"],
    component,
    ...overrides,
  };
}

function renderedFences() {
  return screen.getAllByTestId("ui-fence").map((node) => ({
    code: node.getAttribute("data-code"),
    status: node.getAttribute("data-status"),
    index: node.getAttribute("data-index"),
  }));
}

function assistantMessage(
  registry: CodeFenceRendererRegistry,
  text: string,
  streaming = false,
) {
  return (
    <MemoryRouter>
      <RouteNavigationProvider>
        <CodeFenceRendererRegistryProvider registry={registry}>
          <ConversationMessageContent
            role="assistant"
            attachments={null}
            id="msg_a"
            threadId="thr_a"
            turnId="turn_a"
            streaming={streaming}
            showActions={false}
            mobileActionDisplay="inline"
            text={text}
            timestamp={0}
            projectId="proj_a"
          />
        </CodeFenceRendererRegistryProvider>
      </RouteNavigationProvider>
    </MemoryRouter>
  );
}

function hostedMarkdown(
  registry: CodeFenceRendererRegistry,
  content: string,
  streaming = false,
) {
  return (
    <CodeFenceRendererHost
      registry={registry}
      message={MESSAGE}
      streaming={streaming}
    >
      <MarkdownPreview content={content} />
    </CodeFenceRendererHost>
  );
}

afterEach(() => {
  cleanup();
  resetCodeFenceBoxMemoryForTest();
  resetPluginFrontendBootStateForTest();
  resetAllCrashedPluginSlotsForTest();
  resetPluginSlotStoreForTest();
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("code fence renderers in assistant messages", () => {
  it("renders claimed fences with code, language, per-language index, status, and message", () => {
    const registry = buildCodeFenceRendererRegistry(
      [slot(UiFence)],
      {},
      SETTLED_BOOT,
      {},
    );
    const view = render(
      assistantMessage(
        registry,
        [
          "Intro",
          "",
          "```ui",
          "{ first }",
          "```",
          "",
          "```ts",
          "const between = 1;",
          "```",
          "",
          "```UI extra-meta",
          "{ second }",
          "```",
        ].join("\n"),
      ),
      { wrapper: TestQueryClientProvider },
    );

    expect(renderedFences()).toEqual([
      { code: "{ first }", status: "closed", index: "0" },
      { code: "{ second }", status: "closed", index: "1" },
    ]);
    const first = screen.getAllByTestId("ui-fence")[0];
    expect(first?.getAttribute("data-language")).toBe("ui");
    expect(first?.getAttribute("data-message-id")).toBe("msg_a");
    expect(first?.getAttribute("data-thread-id")).toBe("thr_a");
    expect(first?.getAttribute("data-turn-id")).toBe("turn_a");
    expect(first?.getAttribute("data-project-id")).toBe("proj_a");
    expect(view.container.textContent).toContain("const between = 1;");
    expect(
      view.container.querySelectorAll('button[aria-label="Wrap lines"]'),
    ).toHaveLength(1);
  });

  it("renders claimed fences in document order between the surrounding prose", () => {
    const registry = buildCodeFenceRendererRegistry(
      [slot(UiFence)],
      {},
      SETTLED_BOOT,
      {},
    );
    const view = render(
      assistantMessage(registry, "Before\n\n```ui\n{ a }\n```\n\nAfter"),
      { wrapper: TestQueryClientProvider },
    );
    const fence = screen.getByTestId("ui-fence");
    const before = screen.getByText("Before");
    const after = screen.getByText("After");
    expect(view.container.contains(fence)).toBe(true);
    expect(
      before.compareDocumentPosition(fence) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      fence.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps BB's code block in user messages", () => {
    const registry = buildCodeFenceRendererRegistry(
      [slot(UiFence)],
      {},
      SETTLED_BOOT,
      {},
    );
    const view = render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <CodeFenceRendererRegistryProvider registry={registry}>
            <ConversationMessageContent
              role="user"
              attachments={null}
              initiator="user"
              mentions={[]}
              senderThreadId={null}
              senderThreadTitle={null}
              senderIsPluginSideChat={false}
              systemMessageKind="unlabeled"
              systemMessageSubject={null}
              text={"```ui\n{ mine }\n```"}
              timestamp={0}
              threadId="thr_a"
              turnRequest={{
                isGrouped: false,
                kind: "message",
                status: "accepted",
              }}
            />
          </CodeFenceRendererRegistryProvider>
        </RouteNavigationProvider>
      </MemoryRouter>,
      { wrapper: TestQueryClientProvider },
    );
    expect(screen.queryByTestId("ui-fence")).toBeNull();
    expect(view.container.textContent).toContain("{ mine }");
  });

  it("keeps one component instance and its state from the first streamed line until the reply has finished", () => {
    let mounts = 0;
    function StatefulFence(props: ExperimentalCodeFenceRendererProps) {
      const [clicks, setClicks] = useState(0);
      useEffect(() => {
        mounts += 1;
      }, []);
      return (
        <button
          type="button"
          data-testid="stateful-fence"
          data-code={props.code}
          data-status={props.status}
          data-index={String(props.index)}
          onClick={() => setClicks((value) => value + 1)}
        >
          clicks {clicks}
        </button>
      );
    }
    const registry = buildCodeFenceRendererRegistry(
      [slot(StatefulFence)],
      {},
      SETTLED_BOOT,
      {},
    );
    const steps: ReadonlyArray<readonly [string, string, string]> = [
      ["Intro\n\n```ui\n{ par", "{ par", "streaming"],
      ["Intro\n\n```ui\n{ partial }\n", "{ partial }", "streaming"],
      ["Intro\n\n```ui\n{ partial }\n```\n", "{ partial }", "closed"],
      [
        "Intro\n\n```ui\n{ partial }\n```\n\nLater prose.\n\nMore pro",
        "{ partial }",
        "closed",
      ],
    ];
    const view = render(assistantMessage(registry, steps[0]![0], true), {
      wrapper: TestQueryClientProvider,
    });
    fireEvent.click(screen.getByTestId("stateful-fence"));
    for (const [text, code, status] of steps) {
      view.rerender(assistantMessage(registry, text, true));
      const fence = screen.getByTestId("stateful-fence");
      expect(fence.getAttribute("data-code")).toBe(code);
      expect(fence.getAttribute("data-status")).toBe(status);
      expect(fence.getAttribute("data-index")).toBe("0");
      expect(fence.textContent).toBe("clicks 1");
    }
    expect(
      view.container.querySelectorAll("[data-markdown-preview]"),
    ).toHaveLength(1);

    view.rerender(
      assistantMessage(
        registry,
        "Intro\n\n```ui\n{ partial }\n```\n\nLater prose.\n\nMore prose.",
        false,
      ),
    );
    const settled = screen.getByTestId("stateful-fence");
    expect(settled.textContent).toBe("clicks 1");
    expect(settled.getAttribute("data-status")).toBe("closed");
    expect(screen.getByText("More prose.")).toBeTruthy();
    expect(mounts).toBe(1);
  });

  it("numbers fences across the settled prefix and the live tail of one reply", () => {
    const registry = buildCodeFenceRendererRegistry(
      [slot(UiFence)],
      {},
      SETTLED_BOOT,
      {},
    );
    const view = render(
      assistantMessage(
        registry,
        "```ui\n{ settled }\n```\n\nMiddle prose.\n\n```ui\n{ tail",
        true,
      ),
      { wrapper: TestQueryClientProvider },
    );
    expect(
      view.container.querySelectorAll("[data-markdown-preview]"),
    ).toHaveLength(1);
    expect(renderedFences()).toEqual([
      { code: "{ settled }", status: "closed", index: "0" },
      { code: "{ tail", status: "streaming", index: "1" },
    ]);
  });

  it("reports a fence the reply never closed as unclosed once streaming stops", () => {
    const registry = buildCodeFenceRendererRegistry(
      [slot(UiFence)],
      {},
      SETTLED_BOOT,
      {},
    );
    const view = render(assistantMessage(registry, "```ui\n{ cut", true), {
      wrapper: TestQueryClientProvider,
    });
    expect(renderedFences()).toEqual([
      { code: "{ cut", status: "streaming", index: "0" },
    ]);
    view.rerender(assistantMessage(registry, "```ui\n{ cut", false));
    expect(renderedFences()).toEqual([
      { code: "{ cut", status: "unclosed", index: "0" },
    ]);
  });

  it("removes a fence's component when the fence leaves the message", async () => {
    const registry = buildCodeFenceRendererRegistry(
      [slot(UiFence)],
      {},
      SETTLED_BOOT,
      {},
    );
    const view = render(assistantMessage(registry, "```ui\n{ gone }\n```"), {
      wrapper: TestQueryClientProvider,
    });
    expect(screen.getAllByTestId("ui-fence")).toHaveLength(1);
    view.rerender(assistantMessage(registry, "Plain prose only."));
    await waitFor(() => {
      expect(screen.queryByTestId("ui-fence")).toBeNull();
      expect(
        view.container.querySelector("[data-code-fence-parking]"),
      ).toBeNull();
    });
  });

  it("keeps claimed fences through the sanitized HTML pipeline", () => {
    const registry = buildCodeFenceRendererRegistry(
      [slot(UiFence)],
      {},
      SETTLED_BOOT,
      {},
    );
    render(
      assistantMessage(
        registry,
        "<details><summary>More</summary>hidden</details>\n\n```ui\n<div>page</div>\n```",
      ),
      { wrapper: TestQueryClientProvider },
    );
    return screen.findByTestId("ui-fence").then((fence) => {
      expect(fence.getAttribute("data-code")).toBe("<div>page</div>");
      expect(fence.getAttribute("data-status")).toBe("closed");
    });
  });

  it("isolates a crash to one fence and tries that fence again when its code changes", () => {
    function FragileFence(props: ExperimentalCodeFenceRendererProps) {
      if (props.code.includes("{ bad")) {
        throw new Error("fence boom");
      }
      return <UiFence {...props} />;
    }
    const registry = buildCodeFenceRendererRegistry(
      [slot(FragileFence)],
      {},
      SETTLED_BOOT,
      {},
    );
    const view = render(
      assistantMessage(registry, "```ui\n{ good }\n```\n\n```ui\n{ bad", true),
      { wrapper: TestQueryClientProvider },
    );
    expect(renderedFences()).toEqual([
      { code: "{ good }", status: "closed", index: "0" },
    ]);
    expect(view.container.textContent).toContain("{ bad");
    expect(view.container.textContent).not.toContain("crashed");
    expect(
      view.container.querySelectorAll('button[aria-label="Wrap lines"]'),
    ).toHaveLength(1);

    view.rerender(
      assistantMessage(
        registry,
        "```ui\n{ good }\n```\n\n```ui\n{ fixed }\n```",
        true,
      ),
    );
    expect(renderedFences()).toEqual([
      { code: "{ good }", status: "closed", index: "0" },
      { code: "{ fixed }", status: "closed", index: "1" },
    ]);
    expect(
      view.container.querySelectorAll('button[aria-label="Wrap lines"]'),
    ).toHaveLength(0);
  });

  it("gives a language two plugins claim to the first by plugin id, from the slot store", () => {
    function ZetaFence() {
      return <div data-testid="zeta-fence" />;
    }
    setPluginSlotRegistrations(
      "zeta",
      makePluginRegistrationSet({
        codeFenceRenderers: [
          { id: "zeta-ui", languages: ["ui", "app"], component: ZetaFence },
        ],
      }),
    );
    setPluginSlotRegistrations(
      "alpha",
      makePluginRegistrationSet({
        codeFenceRenderers: [
          { id: "alpha-ui", languages: ["ui"], component: UiFence },
        ],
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
              text: "```ui\n{ contested }\n```\n\n```app\n{ sole }\n```",
              threadId: "thr_main",
              turnId: "turn_top",
            }),
          ]}
          threadRuntimeDisplayStatus="active"
        />
      </MemoryRouter>,
      { wrapper: TestQueryClientProvider },
    );

    const [alphaFence, ...others] = screen.getAllByTestId("ui-fence");
    expect(others).toHaveLength(0);
    expect(alphaFence?.dataset.code).toBe("{ contested }");
    expect(screen.getAllByTestId("zeta-fence")).toHaveLength(1);
  });
});

describe("MarkdownPreview inside a code fence host", () => {
  it.each([
    ["an empty closed fence", "```ui\n```", "closed"],
    ["a closed fence with a blank body", "```ui\n\n```", "closed"],
    ["a longer closing fence", "```ui\na\n`````", "closed"],
    ["a shorter closing run", "````ui\na\n```", "unclosed"],
    ["an over-indented closing run", "```ui\na\n    ```", "unclosed"],
    ["a trailing newline without a closing fence", "```ui\na\n", "unclosed"],
    [
      "a closed fence in a nested list",
      "- x\n\n  - y\n\n    ```ui\n    a\n    ```",
      "closed",
    ],
    [
      "an open fence in a nested list",
      "- x\n\n  - y\n\n    ```ui\n    a\n",
      "unclosed",
    ],
    ["a closed fence in a blockquote", "> ```ui\n> a\n> ```", "closed"],
    ["an open fence in a blockquote", "> ```ui\n> a\n\nafter", "unclosed"],
    ["a closed tilde fence", "~~~ui\na\n~~~", "closed"],
  ])("derives the status from the source for %s", (_label, content, status) => {
    render(
      hostedMarkdown(
        buildCodeFenceRendererRegistry([slot(UiFence)], {}, SETTLED_BOOT, {}),
        content,
      ),
      { wrapper: TestQueryClientProvider },
    );
    expect(screen.getByTestId("ui-fence").getAttribute("data-status")).toBe(
      status,
    );
  });

  it("renders BB's original code block through Original", () => {
    function DelegatingFence({ Original }: ExperimentalCodeFenceRendererProps) {
      return (
        <section data-testid="delegating-fence">
          <Original />
        </section>
      );
    }
    render(
      hostedMarkdown(
        buildCodeFenceRendererRegistry(
          [slot(DelegatingFence)],
          {},
          SETTLED_BOOT,
          {},
        ),
        "```ui\n{ delegated }\n```",
      ),
      { wrapper: TestQueryClientProvider },
    );
    const wrapper = screen.getByTestId("delegating-fence");
    expect(wrapper.textContent).toContain("{ delegated }");
    expect(
      wrapper.querySelector('button[aria-label="Wrap lines"]'),
    ).not.toBeNull();
  });

  it("leaves fences on BB's code block outside a host", () => {
    const view = render(<MarkdownPreview content={"```ui\n{ plain }\n```"} />, {
      wrapper: TestQueryClientProvider,
    });
    expect(screen.queryByTestId("ui-fence")).toBeNull();
    expect(view.container.textContent).toContain("{ plain }");
  });
});

describe("buildCodeFenceRendererRegistry", () => {
  it("gives a language several plugins claim to the user's pick, else the first installed plugin by id, with bundled ones last", () => {
    const alpha = slot(UiFence, {
      pluginId: "alpha",
      languages: ["ui", "app"],
    });
    const zeta = slot(UiFence, { pluginId: "zeta", languages: ["ui"] });
    const bundled = slot(UiFence, {
      pluginId: "aaa-bundled",
      languages: ["ui"],
    });
    const boot = {
      bbPluginIds: new Set(["aaa-bundled"]),
      settledOnce: true,
    };

    const automatic = buildCodeFenceRendererRegistry(
      [bundled, alpha, zeta],
      {},
      boot,
      {},
    );
    expect(automatic.get("ui")).toEqual({ status: "ok", slot: alpha });
    expect(automatic.get("app")).toEqual({ status: "ok", slot: alpha });

    const picked = buildCodeFenceRendererRegistry(
      [bundled, alpha, zeta],
      { ui: "zeta/generative-ui" },
      boot,
      {},
    );
    expect(picked.get("ui")).toEqual({ status: "ok", slot: zeta });
    expect(picked.get("app")).toEqual({ status: "ok", slot: alpha });

    const builtin = buildCodeFenceRendererRegistry(
      [bundled, alpha, zeta],
      { ui: "__builtin__" },
      boot,
      {},
    );
    expect(builtin.has("ui")).toBe(false);
  });
});

describe("a fence whose plugin renderer is still loading", () => {
  const BOOTING = { bbPluginIds: new Set<string>(), settledOnce: false };
  const REMEMBERED = { ui: { pluginId: "demo", id: "generative-ui" } };
  const CONTENT =
    "Before the card.\n\n```ui\n{ pending }\n```\n\nAfter the card.";

  function layOut(columnWidth: number) {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this.hasAttribute("data-code-fence-placeholder")) {
          return new DOMRect(0, 100, columnWidth, 320);
        }
        if (this.textContent === "Before the card.") {
          return new DOMRect(0, 60, columnWidth, 28);
        }
        if (this.textContent === "After the card.") {
          return new DOMRect(0, 432, columnWidth, 28);
        }
        return new DOMRect(0, 0, columnWidth, 0);
      },
    );
  }

  function drawOnce(streaming: boolean, columnWidth = 600) {
    const deliverResizes = stubResizeObserverDeliveries();
    layOut(columnWidth);
    const drawn = render(
      hostedMarkdown(
        buildCodeFenceRendererRegistry([slot(UiFence)], {}, SETTLED_BOOT, {}),
        CONTENT,
        streaming,
      ),
      { wrapper: TestQueryClientProvider },
    );
    deliverResizes();
    drawn.unmount();
    vi.restoreAllMocks();
  }

  function reopen(columnWidth: number, boot = BOOTING) {
    layOut(columnWidth);
    return render(
      hostedMarkdown(
        buildCodeFenceRendererRegistry([], {}, boot, REMEMBERED),
        CONTENT,
      ),
      { wrapper: TestQueryClientProvider },
    );
  }

  it("holds a remembered language while plugins load, then waits for its plugin on BB's code block", () => {
    const ui = slot(UiFence);
    expect(
      buildCodeFenceRendererRegistry([], {}, BOOTING, REMEMBERED).get("ui"),
    ).toEqual({ status: "loading" });
    expect(
      buildCodeFenceRendererRegistry([ui], {}, BOOTING, REMEMBERED).get("ui"),
    ).toEqual({ status: "ok", slot: ui });
    expect(
      buildCodeFenceRendererRegistry([], {}, SETTLED_BOOT, REMEMBERED).get(
        "ui",
      ),
    ).toEqual({ status: "waiting", plugin: REMEMBERED.ui });
    expect(
      buildCodeFenceRendererRegistry(
        [],
        { ui: "__builtin__" },
        SETTLED_BOOT,
        REMEMBERED,
      ).has("ui"),
    ).toBe(false);
  });

  it("fills the box the renderer last drew with a skeleton, margins included", () => {
    drawOnce(false);
    const { container } = reopen(600);
    const reserved = container.querySelector<HTMLElement>(
      "[data-code-fence-reserved]",
    );
    expect(reserved?.style.height).toBe("320px");
    expect(reserved?.style.marginTop).toBe("12px");
    expect(reserved?.style.marginBottom).toBe("12px");
    expect(reserved?.textContent).toBe("");
  });

  it("keeps the box for each recent column width", () => {
    drawOnce(false, 600);
    drawOnce(false, 420);
    for (const width of [600, 420]) {
      const { container, unmount } = reopen(width);
      expect(
        container.querySelector<HTMLElement>("[data-code-fence-reserved]")
          ?.style.height,
      ).toBe("320px");
      unmount();
      vi.restoreAllMocks();
    }
  });

  it.each([
    ["the column is a different width", true, 420, BOOTING],
    ["the renderer only drew it while the reply streamed", false, 600, BOOTING],
    ["plugins settled without the renderer", true, 600, SETTLED_BOOT],
  ])("shows BB's code block when %s", (_label, finished, width, boot) => {
    drawOnce(!finished);
    if (boot === SETTLED_BOOT) {
      markPluginFrontendBootStarted();
      markPluginFrontendsSettled();
    }
    const { container } = reopen(width, boot);
    expect(container.querySelector("[data-code-fence-reserved]")).toBeNull();
    expect(container.textContent).toContain("{ pending }");
  });

  it("keeps the box the renderer last drew while it waits for its plugin past the loading deadline, with the code and status inside", () => {
    drawOnce(false);
    markPluginFrontendBootStarted();
    const { container } = reopen(600, SETTLED_BOOT);
    const reserved = container.querySelector<HTMLElement>(
      "[data-code-fence-reserved]",
    );
    expect(reserved?.style.height).toBe("320px");
    expect(reserved?.style.marginTop).toBe("12px");
    expect(reserved?.textContent).toContain("{ pending }");
    expect(
      reserved?.querySelector('[role="status"]')?.textContent ?? null,
    ).toBe("Waiting for demo to load.");
  });

  it.each([
    ["is still loading", false, false, "Waiting for demo to load."],
    ["failed to load", true, true, "demo didn't load."],
    ["was turned off", true, false, null],
  ])(
    "labels BB's code block while the awaited plugin %s",
    (_label, settled, failed, status) => {
      markPluginFrontendBootStarted();
      setPluginFrontendLoadFailed(failed);
      if (settled) markPluginFrontendsSettled();
      const { container } = reopen(600, SETTLED_BOOT);
      expect(container.textContent).toContain("{ pending }");
      expect(screen.queryByRole("status")?.textContent ?? null).toBe(status);
    },
  );
});

describe("the loading deadline for code fence renderers", () => {
  function DemoFence(props: ExperimentalCodeFenceRendererProps) {
    return <div data-testid="demo-fence">{props.code}</div>;
  }

  function registerDemoFence() {
    setPluginSlotRegistrations(
      "demo",
      makePluginRegistrationSet({
        codeFenceRenderers: [
          { id: "demo-ui", languages: ["ui"], component: DemoFence },
        ],
      }),
    );
  }

  function timeline(text: string) {
    return (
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
              turnId: "turn_top",
            }),
          ]}
          threadRuntimeDisplayStatus="active"
        />
      </MemoryRouter>
    );
  }

  function rememberedWinners(): string | null {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith("bb.code-fence-resolved")) {
        return localStorage.getItem(key);
      }
    }
    return null;
  }

  afterEach(() => {
    localStorage.clear();
  });

  it("shows the code once the deadline passes, keeps the remembered renderer, and swaps the card in when it arrives", () => {
    registerDemoFence();
    markPluginFrontendBootStarted();
    markPluginFrontendsSettled();
    render(timeline("```ui\n{ first }\n```"), {
      wrapper: TestQueryClientProvider,
    });
    const remembered = rememberedWinners();
    expect(remembered).toContain("demo-ui");
    cleanup();
    resetPluginSlotStoreForTest();
    resetPluginFrontendBootStateForTest();

    markPluginFrontendBootStarted();
    const { container } = render(timeline("```ui\n{ reopened }\n```"), {
      wrapper: TestQueryClientProvider,
    });
    expect(screen.queryByRole("status")).toBeNull();

    act(() => markPluginFrontendLoadingDeadlineReached());
    expect(container.textContent).toContain("{ reopened }");
    expect(screen.getByRole("status").textContent).toBe(
      "Waiting for demo to load.",
    );
    expect(rememberedWinners()).toBe(remembered);

    act(() => registerDemoFence());
    expect(screen.getByTestId("demo-fence").textContent).toBe("{ reopened }");
    expect(screen.queryByRole("status")).toBeNull();
  });
});
