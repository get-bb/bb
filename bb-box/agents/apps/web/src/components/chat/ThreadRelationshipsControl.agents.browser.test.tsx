import { cloneElement, type ReactElement, type ReactNode } from "react";
import { ThreadId } from "@bb-box/agents-shared/types";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

const state = vi.hoisted(() => ({
  shown: null as unknown,
  /** The parent's sub-threads, as its own state says them: the projection's linked sub-agents. */
  subthreads: [] as unknown[],
  get projection(): unknown {
    return this.shown;
  },
  set projection(projection: unknown) {
    this.shown = projection;
    const subagents = (
      projection as { subagents?: { childThreadId: string | null }[] } | null
    )?.subagents;
    this.subthreads = (subagents ?? []).filter(
      (agent) => agent.childThreadId !== null,
    );
  },
  navigate: vi.fn(),
  shells: [] as unknown[],
  projects: [] as unknown[],
  showTooltips: false,
  command: vi.fn().mockResolvedValue({ _tag: "Success" }),
  workflowCommand: vi.fn().mockResolvedValue({ _tag: "Success" }),
  toast: vi.fn(),
}));

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => state.navigate) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useThreadRelationshipShells: (() => state.shells) as never,
  useProjects: (() => state.projects) as never,
}));
vi.mock(import("../../state/threadViews"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useThreadSubthreads: (() => state.subthreads) as never,
    // The thread shown, once its state is held: its own summary says its parent.
    useThreadChat: ((threadId: string | null) => {
      const thread = (
        state.projection as {
          thread?: { id: string; lineage?: { parentThreadId?: string | null } };
        } | null
      )?.thread;
      if (threadId === null || thread === undefined || thread.id !== threadId)
        return actual.useThreadChat(threadId);
      return {
        ...actual.useThreadChat(null),
        state: {},
        summary: {
          id: thread.id,
          parentId: thread.lineage?.parentThreadId ?? null,
        },
      };
    }) as never,
  };
});
vi.mock(import("../../lib/archivedThreadsState"), async (original) => ({
  ...(await original()),
  useArchivedThreadSnapshots: (() => ({ snapshots: [] })) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.command) as never,
}));
vi.mock(import("~/toasts"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    toastManager: { ...actual.toastManager, add: state.toast } as never,
  };
});
// Tooltip and hover card content renders inline so the suite can read every row's agent
// details across many states without hovering each row.
const inlineHint = vi.hoisted(
  () =>
    ({ children, content }: { children: ReactNode; content: ReactNode }) => (
      <>
        {children}
        {state.showTooltips ? <div role="tooltip">{content}</div> : null}
      </>
    ),
);
vi.mock(import("@astryxdesign/core/Tooltip"), async (original) => ({
  ...(await original()),
  Tooltip: inlineHint as never,
}));
vi.mock(import("@astryxdesign/core/HoverCard"), async (original) => ({
  ...(await original()),
  HoverCard: inlineHint as never,
}));

import { act, render as renderUi } from "../../../test/render";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";

async function setup() {
  state.shells = [];
  state.projects = [];
  state.showTooltips = false;
  state.navigate.mockClear();
  state.command.mockClear();
  state.workflowCommand.mockReset().mockResolvedValue({ _tag: "Success" });
  state.toast.mockClear();
  state.projection = null;

  await using stack = new AsyncDisposableStack();
  const screen = stack.use(await renderUi(null));
  const container = screen.container;
  let current: ReactElement;

  async function render(element: ReactElement) {
    current = element;
    await act(async () => screen.rerender(element));
  }
  // The mocked hooks read `state` while rendering, so a new element picks up changes.
  const update = async () =>
    await act(async () => screen.rerender(cloneElement(current)));
  const click = async (element: HTMLElement) =>
    await act(async () => element.click());
  const buttons = () => [...container.querySelectorAll("button")];
  const allByLabel = (label: string) =>
    buttons().filter((button) => button.getAttribute("aria-label") === label);
  function byLabel(label: string) {
    const matches = allByLabel(label);
    if (matches.length !== 1)
      throw new Error(`Expected one "${label}" button, got ${matches.length}`);
    return matches[0]!;
  }
  const sectionToggles = (expanded: boolean) =>
    buttons().filter(
      (button) =>
        button.getAttribute("aria-expanded") === String(expanded) &&
        !button.hasAttribute("aria-label"),
    );
  function sectionToggle(expanded: boolean) {
    const [toggle] = sectionToggles(expanded);
    if (!toggle)
      throw new Error(
        `No ${expanded ? "expanded" : "collapsed"} section toggle`,
      );
    return toggle;
  }
  const heading = () => container.querySelector("h3")?.textContent;
  const buttonsWithLabel = (matches: (label: string) => boolean) =>
    buttons().filter((button) =>
      matches(button.getAttribute("aria-label") ?? ""),
    );
  // Joins rendered text nodes; `visibleOnly` drops screen-reader-only text.
  function textNodes(separator: string, visibleOnly = false) {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const parts: string[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (visibleOnly && node.parentElement?.closest(".sr-only")) continue;
      parts.push(node.textContent ?? "");
    }
    return parts.join(separator);
  }

  const environment = stack.move();
  return {
    container,
    render,
    update,
    click,
    buttons,
    allByLabel,
    byLabel,
    sectionToggles,
    sectionToggle,
    heading,
    buttonsWithLabel,
    textNodes,
    [Symbol.asyncDispose]: () => environment.disposeAsync(),
  };
}

it("shows the matching child agent details and refreshes them when the agent settles", async () => {
  await using fixture = await setup();
  const {
    render,
    update,
    click,
    buttons,
    sectionToggles,
    sectionToggle,
    heading,
    textNodes,
  } = fixture;
  const agent = {
    id: "agent-1",
    driver: "codex",
    providerInstanceId: "codex",
    childThreadId: "child-1",
    title: "Checker",
    prompt: "Check the change",
    model: "gpt-5.4",
    status: "running",
    progress: "Running checks",
    result: null,
    startedAt: DateTime.makeUnsafe("2026-09-16T12:00:00Z"),
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-09-16T12:00:00Z"),
  };
  const projection = {
    thread: {
      id: "parent",
      lineage: { relationshipToParent: null },
      activeProviderThreadId: null,
    },
    runs: [],
    providerThreads: [],
    providerSessions: [],
    contextTransfers: [],
    subagents: [
      {
        ...agent,
        id: "unlinked",
        childThreadId: null,
        title: "Unlinked agent",
      },
      agent,
      {
        ...agent,
        id: "agent-2",
        childThreadId: "child-2",
        title: "Worker",
        model: "gpt-5.3",
      },
    ],
  };
  state.projection = projection;
  const panel = <ThreadRelationshipsPanel threadId={ThreadId.make("parent")} />;
  await render(panel);
  const text = () => textNodes(" ").replace(/\s+/g, " ");
  expect(text()).toContain("Checker");
  expect(text()).toContain("Lineage (2 running)");
  expect(text()).toContain("running");
  expect(text()).not.toContain("gpt-5.4");
  expect(text()).not.toContain("gpt-5.3");
  expect(text()).not.toContain("tok");
  expect(text()).not.toContain("Unlinked agent");
  expect(text()).not.toContain("Active agents");
  expect(sectionToggles(true)).toHaveLength(0);

  state.projection = {
    ...projection,
    subagents: [
      {
        ...agent,
        status: "completed",
        progress: undefined,
        result: "All checks passed",
        completedAt: DateTime.makeUnsafe("2026-09-16T12:02:15Z"),
      },
    ],
  };
  await update();
  expect(heading()).toBe("Lineage");
  expect(text()).toContain("Previous agents (1)");
  expect(text()).not.toContain("Checker");
  await click(sectionToggle(false));
  expect(text()).toContain("Checker");
  expect(text()).toContain("Checker 2m");
  expect(text()).not.toContain("(1)");
  expect(text()).not.toContain("Done");
  expect(text()).not.toContain("running");
  expect(text()).not.toContain("Worker");
  await click(sectionToggle(true));
  expect(text()).not.toContain("Checker");
  expect(text()).toContain("Previous agents (1)");
  await click(sectionToggle(false));
  expect(text()).toContain("Checker");

  state.projection = {
    ...projection,
    subagents: Array.from({ length: 8 }, (_, index) => ({
      ...agent,
      id: `running-agent-${index}`,
      childThreadId: `running-child-${index}`,
    })),
  };
  await update();
  expect(text()).toContain("Lineage (8 running)");

  state.projection = {
    ...projection,
    subagents: Array.from({ length: 8 }, (_, index) => ({
      ...agent,
      id: `old-agent-${index}`,
      childThreadId: `old-child-${index}`,
      status: index === 7 ? "failed" : "completed",
      title: `Old agent ${index}`,
      result: index === 7 ? "Earlier build failed" : "Done",
      completedAt: DateTime.makeUnsafe("2026-09-16T12:02:15Z"),
    })),
  };
  await update();
  expect(text()).toContain("1 failed");
  expect(text()).not.toContain("Old agent 7");
  await click(
    buttons().find((button) => button.textContent?.startsWith("Show "))!,
  );
  expect(text()).toContain("Old agent 7");
});

it("keeps active supervisor status and task timing after its child turn ends", async () => {
  await using fixture = await setup();
  const { render, buttons, heading, textNodes, container } = fixture;
  using _now = vi
    .spyOn(Date, "now")
    .mockReturnValue(Date.parse("2026-09-16T12:05:15Z"));
  state.showTooltips = true;
  // The child request follows task creation by milliseconds, but finishing that
  // turn does not settle a supervisor still waiting on its worker.
  state.shells = [
    {
      id: "child-1",
      title: "Supervisor",
      latestRun: {
        runId: "run-child-1",
        status: "completed",
        requestedAt: "2026-09-16T12:00:00.003Z",
        startedAt: "2026-09-16T12:00:01.000Z",
        completedAt: "2026-09-16T12:02:09.000Z",
      },
      runtime: { status: "completed", activeRunId: null },
      lineage: { parentThreadId: "parent", relationshipToParent: "subagent" },
      model: { model: "anthropic/claude-opus-5" },
    },
  ];
  const projection = {
    thread: {
      id: "parent",
      lineage: { relationshipToParent: null },
      activeProviderThreadId: null,
    },
    runs: [],
    providerThreads: [],
    providerSessions: [],
    contextTransfers: [],
    subagents: [
      {
        id: "agent-1",
        origin: "app_owned",
        driver: "claudeAgent",
        providerInstanceId: "claudeAgent",
        childThreadId: "child-1",
        title: "Supervisor",
        prompt: "Coordinate the worker",
        model: "claude-opus-5-5",
        status: "running",
        progress: "Waiting for the worker to finish",
        result: null,
        startedAt: DateTime.makeUnsafe("2026-09-16T12:00:00Z"),
        completedAt: null,
        updatedAt: DateTime.makeUnsafe("2026-09-16T12:00:00Z"),
      },
    ],
  };
  for (const status of ["pending", "running", "waiting"]) {
    state.projection = {
      ...projection,
      subagents: [{ ...projection.subagents[0], status }],
    };
    await render(
      <ThreadRelationshipsPanel threadId={ThreadId.make("parent")} />,
    );

    expect(heading()).toBe(
      status === "running" ? "Lineage (1 running)" : "Lineage",
    );
    expect(textNodes(" ")).not.toContain("Previous agents");
    expect(
      buttons().some((button) => button.textContent?.includes("Supervisor")),
    ).toBe(true);
    const tooltip = container.querySelector('[role="tooltip"]')?.textContent;
    expect.soft(tooltip).toContain(status);
    expect.soft(tooltip).toContain("5m 15s");
  }
});

it("shows the parent's own visible status as parent and child activity change", async () => {
  await using fixture = await setup();
  const { render, update, textNodes } = fixture;
  const parent = {
    id: "parent",
    title: "Parent conversation",
    runtime: { status: "running", activeRunId: "run-parent" as string | null },
    lineage: { parentThreadId: null, relationshipToParent: null },
    model: { model: "anthropic/claude-opus-5" },
  };
  const child = {
    id: "child",
    title: "Current fork",
    runtime: { status: "completed", activeRunId: null as string | null },
    lineage: { parentThreadId: "parent", relationshipToParent: "fork" },
    model: { model: "anthropic/claude-opus-5" },
  };
  state.projection = {
    thread: { ...child, activeProviderThreadId: null },
    runs: [],
    providerThreads: [],
    providerSessions: [],
    contextTransfers: [],
    subagents: [],
  };
  const shells = (parentShell: typeof parent, childShell: typeof child) => [
    parentShell,
    childShell,
  ];
  state.shells = shells(parent, child);
  const panel = <ThreadRelationshipsPanel threadId={ThreadId.make("child")} />;
  await render(panel);
  const visibleText = () => textNodes(" ", true);
  expect(visibleText()).toContain("Parent conversation");
  expect(visibleText()).toContain("Running");
  state.shells = shells(
    { ...parent, runtime: { status: "completed", activeRunId: null } },
    { ...child, runtime: { status: "running", activeRunId: null } },
  );
  await update();
  expect(visibleText()).toContain("Done");
  expect(visibleText()).not.toContain("Running");
});
