// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it } from "vitest";
import type { ActiveThinking } from "@bb/domain";
import type { TimelineRow } from "@bb/server-contract";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  approvalRow,
  backgroundScriptRow,
  commandRow,
  conversationRow,
  delegationRow,
  fileReadRow,
  questionRow,
  systemRow,
  toolRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { ThreadProviderContext } from "../thread-provider-context";
import { ThreadTimelineSurface } from "./ThreadTimelineSurface";
import { compactTimeline } from "./compact-activity";

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
});

const thought = systemRow({
  id: "thought",
  operationKind: "reasoning",
  title: "Thought",
  detail: "Checking the inputs.",
  turnId: "turn-1",
  startedAt: 1000,
  completedAt: 2000,
});
const tool = toolRow({
  id: "read",
  toolName: "Inspect",
  startedAt: 2000,
  durationMs: 11000,
});
const reply = conversationRow({ text: "Here is the answer.", seq: 10 });
function group(rows: TimelineRow[]) {
  return compactTimeline({
    rows,
    threadId: tool.threadId,
    activeThinking: null,
    working: false,
  });
}

it("groups contiguous activity per turn without swallowing messages or preloaded summaries", () => {
  const nested = delegationRow({ startedAt: 3000, childRows: [toolRow()] });
  const earlier = turnRow({ children: null });
  const another = toolRow({ turnId: "turn-2" });
  expect(
    group([earlier, thought, tool, nested, reply, tool, another]).rows,
  ).toMatchObject([
    earlier,
    {
      kind: "turn",
      children: [thought, tool, nested],
      summaryCount: 3,
      startedAt: 1000,
      completedAt: 13000,
    },
    reply,
    { kind: "turn", children: [tool] },
    { kind: "turn", children: [another] },
  ]);
});

it("keeps approvals, background controls, notices, failures and interruptions out of disclosures", () => {
  const script = {
    itemId: "task",
    jobId: "j_42",
    status: "pending" as const,
    completedAt: null,
  };
  const controls: TimelineRow[] = [
    approvalRow({}),
    questionRow({}),
    toolRow({ approvalStatus: "waiting_for_approval" }),
    commandRow({ command: "run", approvalStatus: "denied" }),
    commandRow({ command: "run", exitCode: 1 }),
    backgroundScriptRow({
      stoppable: true,
      taskStatus: "running",
      status: "pending",
    }),
    { ...delegationRow(), backgroundScript: script },
    { ...delegationRow(), backgroundScript: { ...script, status: "error" } },
    toolRow({ status: "error" }),
    systemRow({ operationKind: "warning" }),
    systemRow({ operationKind: "thread-interrupted" }),
    systemRow({ systemKind: "error", status: "error" }),
  ];
  for (const control of controls) {
    const rows = group([tool, control, thought]).rows;
    expect(rows).toHaveLength(3);
    expect(rows[1]).toBe(control);
  }
  const child = delegationRow({ id: "child", childRows: [approvalRow({})] });
  const parent = delegationRow({ id: "parent", childRows: [child] });
  const result = group([parent]);
  expect(result.reveal).toEqual(new Set(["parent", "child"]));
  expect(result.rows[0]).toBe(parent);
  const summary = turnRow({ children: [parent] });
  expect(group([summary]).reveal.has(summary.id)).toBe(true);
  const finished = {
    ...delegationRow({ startedAt: 1000 }),
    backgroundScript: {
      ...script,
      status: "completed" as const,
      completedAt: 15000,
    },
  };
  expect(group([tool, finished]).rows).toMatchObject([
    { kind: "turn", summaryCount: 2, completedAt: 15000 },
  ]);
});

function transcript() {
  setPluginSlotRegistrations(
    "owner",
    makePluginRegistrationSet({
      providerIcons: [
        {
          providerKind: "agent",
          providerId: "demo",
          icon: () => null,
          activity: "compact",
        },
      ],
    }),
  );
  const client = new QueryClient();
  return (
    rows: TimelineRow[],
    working = false,
    activeThinking: ActiveThinking | null = null,
    pluginId = "owner",
  ) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ThreadProviderContext.Provider
          value={{ providerId: "demo", pluginId }}
        >
          <ThreadTimelineSurface
            activeTurnDisplay="rollup"
            activeThinking={activeThinking}
            contextBoundarySeq={null}
            isThreadTimelinePending={false}
            showOngoingIndicator={working}
            threadId={tool.threadId}
            threadRuntimeDisplayStatus={working ? "active" : "idle"}
            timelineError={false}
            timelineRows={rows}
          />
        </ThreadProviderContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

it("keeps a single disclosure open as thinking streams, tools run and the answer arrives", () => {
  const view = transcript();
  const thinking = {
    id: thought.id,
    text: "Checking the inputs.",
    startedAt: 1000,
    updatedAt: 1500,
  };
  const { container, rerender } = render(view([], true, thinking));
  const disclosure = screen.getByRole("button", { name: /Thinking.*1 step/ });
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  expect(container.textContent).not.toContain(thinking.text);
  fireEvent.click(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(
    container.querySelector('[data-timeline-row-id="thought"]'),
  ).not.toBeNull();
  rerender(
    view([thought, { ...tool, status: "pending", completedAt: null }], true),
  );
  expect(screen.getByRole("button", { name: /Working.*2 steps/ })).toBe(
    disclosure,
  );
  expect(
    container.querySelector('[data-timeline-row-id="read"]'),
  ).not.toBeNull();
  rerender(view([thought, tool, reply]));
  expect(screen.getByRole("button", { name: /Worked for 12s.*2 steps/ })).toBe(
    disclosure,
  );
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(container.textContent).toContain("Here is the answer.");
  fireEvent.click(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
});

it("does not let an unrelated icon override change the thread's display", () => {
  const view = transcript();
  const { container } = render(view([tool], false, null, "another-owner"));
  expect(
    container.querySelector('[data-timeline-row-id="read"]'),
  ).not.toBeNull();
  expect(screen.queryByRole("button", { name: /1 step/ })).toBeNull();
});

it("uses a high-level label for a nested live call without displaying raw arguments", () => {
  const view = transcript();
  const nested = delegationRow({
    status: "pending",
    childRows: [
      fileReadRow({ path: "/workspace/private-file", status: "pending" }),
    ],
  });
  const { container } = render(view([nested], true));
  expect(
    screen
      .getByRole("button", { name: /Reading files.*1 step/ })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  expect(container.textContent).not.toContain("private-file");
});

it("keeps live background jobs visible without automatically opening script output", () => {
  const view = transcript();
  const call = {
    ...delegationRow({ id: "background", output: "Raw script output" }),
    backgroundScript: {
      itemId: "script",
      jobId: "j_1",
      status: "pending" as const,
      completedAt: null,
    },
  };
  const { container } = render(view([tool, call], true));
  const job = container.querySelector('[data-timeline-row-id="background"]');
  expect(job?.querySelector("button")?.getAttribute("aria-expanded")).toBe(
    "false",
  );
  expect(job?.textContent).not.toContain("Raw script output");
});
