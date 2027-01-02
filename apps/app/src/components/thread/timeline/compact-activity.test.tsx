// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { AgentMessageProps } from "@get-bb/plugin/ui";
import { afterEach, expect, it, vi } from "vitest";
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
import { compactTimeline, hiddenTimeline } from "./compact-activity";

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

it("keeps input requests and notices visible, but hides background and failed work in hidden mode", () => {
  const script = {
    itemId: "task",
    jobId: "j_42",
    status: "pending" as const,
    completedAt: null,
  };
  const failures: TimelineRow[] = [
    commandRow({ command: "run", approvalStatus: "denied" }),
    commandRow({ command: "run", exitCode: 1 }),
    { ...delegationRow(), backgroundScript: { ...script, status: "error" } },
    delegationRow({ status: "error", childRows: [toolRow()] }),
    toolRow({ status: "error" }),
    toolRow({ status: "interrupted" }),
  ];
  const controls: TimelineRow[] = [
    approvalRow({}),
    questionRow({}),
    toolRow({ approvalStatus: "waiting_for_approval" }),
    systemRow({ operationKind: "warning" }),
    systemRow({ operationKind: "thread-interrupted" }),
    systemRow({ systemKind: "error", status: "error" }),
  ];
  const background: TimelineRow[] = [
    backgroundScriptRow({
      stoppable: true,
      taskStatus: "running",
      status: "pending",
    }),
    { ...delegationRow(), backgroundScript: script },
    { ...delegationRow({ status: "pending" }), background: true },
  ];
  for (const row of [...controls, ...background, ...failures]) {
    const rows = group([tool, row, thought]).rows;
    expect(rows).toHaveLength(3);
    expect(rows[1]).toBe(row);
  }
  for (const row of [...background, ...failures]) {
    expect(hiddenTimeline([tool, row, reply]).rows).toEqual([reply]);
  }
  for (const control of controls) {
    expect(hiddenTimeline([tool, control, thought]).rows).toEqual([control]);
  }
  const child = delegationRow({ id: "child", childRows: [approvalRow({})] });
  const parent = delegationRow({ id: "parent", childRows: [child] });
  const result = group([parent]);
  expect(hiddenTimeline([parent]).reveal).toEqual(new Set(["parent", "child"]));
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

function transcript(
  message?: (props: AgentMessageProps) => React.ReactElement,
  activity: "compact" | "hidden" = "compact",
) {
  setPluginSlotRegistrations(
    "owner",
    makePluginRegistrationSet({
      providerIcons: [
        {
          providerKind: "agent",
          providerId: "demo",
          icon: () => null,
          activity,
          timelineFooter:
            activity === "hidden"
              ? ({ working, action }) =>
                  working ? <span>{action ?? "Typing"}</span> : null
              : undefined,
          message,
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

it("shows only the footer during hidden work and no trace after completion", () => {
  const view = transcript(undefined, "hidden");
  const prompt = conversationRow({
    id: "request",
    seq: 1,
    role: "user",
    text: "Please check",
  });
  const thinking = {
    id: thought.id,
    text: "Private thinking",
    startedAt: 100,
    updatedAt: 120,
  };
  const { container, rerender } = render(view([prompt], true, thinking));
  const indicator = screen.getByText("Typing");
  expect(container.textContent).not.toMatch(/Thinking|Working|Private/);
  rerender(view([prompt, thought, { ...tool, status: "pending" }], true));
  expect(screen.getByText("Typing")).toBe(indicator);
  expect(container.textContent).not.toMatch(/Inspect|Working|Thinking/);
  expect(container.querySelector('[data-timeline-row-id="read"]')).toBeNull();
  const failed = toolRow({
    id: "failed",
    toolName: "codemode",
    status: "error",
    presentation: {
      icon: { glyph: "Code" },
      label: { pending: "Inspect jobs", completed: "Inspect jobs" },
    },
  });
  rerender(view([prompt, thought, tool, failed, reply]));
  expect(screen.getByText("Please check")).toBeTruthy();
  expect(screen.getByText("Here is the answer.")).toBeTruthy();
  expect(container.textContent).not.toMatch(
    /Typing|Thinking|Worked|Working|Inspect/,
  );
  rerender(view([prompt, tool], true, null, "other"));
  expect(screen.queryByText("Typing")).toBeNull();
});

it("leaves bb's notices and other agents' messages out of a hidden timeline", () => {
  const ask = conversationRow({ id: "ask", seq: 1, role: "user", text: "Go" });
  const from = (
    id: string,
    initiator: "system" | "agent",
    systemMessageKind?: "child-completed" | "child-failed",
  ) =>
    conversationRow({
      id,
      seq: 2,
      role: "user",
      text: id,
      initiator,
      systemMessageKind,
    });
  const agent = from("agent", "agent");
  const unlabeled = from("unlabeled", "system");
  const done = from("done", "system", "child-completed");
  const failed = from("failed", "system", "child-failed");
  expect(
    hiddenTimeline([
      ask,
      done,
      turnRow({ children: [failed, reply] }),
      agent,
      unlabeled,
    ]).rows,
  ).toEqual([ask, reply, unlabeled]);
  expect(group([ask, done, agent]).rows).toEqual([ask, done, agent]);
});

it("tells the footer what the agent says it is doing, and nothing it didn't write", () => {
  const view = transcript(undefined, "hidden");
  const prompt = conversationRow({
    id: "ask",
    seq: 1,
    role: "user",
    text: "Am I free on Friday?",
  });
  const script = (
    id: string,
    description: string | undefined,
    status: "pending" | "completed",
  ) => {
    const label = description ?? "Running script";
    return toolRow({
      id,
      toolName: "codemode",
      toolArgs: { code: "secret()", ...(description && { description }) },
      status,
      presentation: {
        icon: { glyph: "Code" },
        label: { pending: label, completed: label },
      },
    });
  };
  const checking = script("one", "Checking your calendar", "pending");
  const { container, rerender } = render(view([prompt], true));
  const shows = (rows: TimelineRow[], working = true) => {
    rerender(view(rows, working));
    return container.textContent;
  };
  expect(shows([prompt, checking])).toContain("Checking your calendar");
  expect(container.textContent).not.toMatch(/secret|Typing/);
  const checked = script("one", "Checking your calendar", "completed");
  expect(shows([prompt, checked, thought])).toContain("Checking your calendar");
  expect(
    shows([
      prompt,
      checking,
      reply,
      script("two", "Writing it down", "completed"),
    ]),
  ).toContain("Checking your calendar");
  expect(
    shows([prompt, checked, script("two", undefined, "pending")]),
  ).not.toContain("Running script");
  expect(shows([prompt, { ...tool, status: "pending" }])).toContain("Typing");
  expect(shows([prompt, turnRow({ children: [checking] })])).toContain(
    "Checking your calendar",
  );
  expect(shows([prompt, checked, reply, { ...prompt, id: "next" }])).toContain(
    "Typing",
  );
  expect(shows([prompt, checked, reply], false)).not.toMatch(
    /Typing|Checking your calendar/,
  );
});

it("keeps messages and nested requests without showing their routine siblings", () => {
  const question = questionRow({});
  const child = delegationRow({
    id: "delegate",
    childRows: [tool, question, thought],
  });
  const parent = delegationRow({ id: "parent", childRows: [child] });
  const history = turnRow({ children: [thought, reply, parent] });
  const visible = hiddenTimeline([history]);
  expect(visible.rows).toEqual([
    reply,
    { ...parent, childRows: [{ ...child, childRows: [question] }] },
  ]);
  expect(visible.reveal.has(child.id)).toBe(true);
  expect(child.childRows).toHaveLength(3);
});

it("keeps a single disclosure open as thinking streams, tools run and the answer arrives", () => {
  const view = transcript();
  const thinking = {
    id: thought.id,
    text: "Checking the inputs.",
    startedAt: 1000,
    updatedAt: 1500,
  };
  const { container, rerender } = render(view([], true, thinking));
  const disclosure = screen.getByRole("button", { name: /^Thinking…/ });
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  expect(container.textContent).not.toContain(thinking.text);
  expect(disclosure.textContent).not.toContain("step");
  fireEvent.click(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(
    container.querySelector('[data-timeline-row-id="thought"]'),
  ).not.toBeNull();
  rerender(
    view([thought, { ...tool, status: "pending", completedAt: null }], true),
  );
  expect(screen.getByRole("button", { name: /^Working…/ })).toBe(disclosure);
  expect(
    container.querySelector('[data-timeline-row-id="read"]'),
  ).not.toBeNull();
  rerender(view([thought, tool, reply]));
  expect(screen.getByRole("button", { name: /^Worked for 12s/ })).toBe(
    disclosure,
  );
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(container.textContent).toContain("Here is the answer.");
  expect(disclosure.textContent).not.toContain("steps");
  fireEvent.click(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
});

it("frames only the owner's conversation across work and turns, preserving content and actions", () => {
  const view = transcript(
    ({ message, previousMessage, nextMessage, content, actions }) => (
      <div
        data-testid={"frame-" + message.role}
        data-before={previousMessage?.id}
        data-after={nextMessage?.id}
      >
        {content}
        {actions}
      </div>
    ),
  );
  const prompt = conversationRow({
    role: "user",
    id: "question",
    text: "Hello",
    seq: 1,
  });
  const response = conversationRow({
    id: "answer",
    text: "**Ready**",
    turnId: "another",
    seq: 5,
  });
  const followUp = conversationRow({
    role: "user",
    id: "follow-up",
    text: "Thanks",
    seq: 6,
  });
  const rows = [prompt, tool, response, followUp];
  const { container, rerender } = render(view(rows));
  const prompts = screen.getAllByTestId("frame-user");
  expect(prompts.map((prompt) => prompt.textContent)).toEqual([
    expect.stringContaining("Hello"),
    expect.stringContaining("Thanks"),
  ]);
  expect(prompts[0]?.closest("[data-message-column]")).toBeTruthy();
  expect(screen.getByTestId("frame-assistant").dataset.after).toBe("follow-up");
  expect(screen.getByTestId("frame-assistant").dataset.before).toBe("question");
  expect(
    screen.getByTestId("frame-assistant").querySelector("strong")?.textContent,
  ).toBe("Ready");
  expect(container.querySelectorAll("time")).toHaveLength(0);
  expect(screen.getByRole("button", { name: /Worked/ })).toBeTruthy();
  expect(
    screen.getAllByRole("button", { name: "Message actions" }),
  ).toHaveLength(3);
  rerender(view(rows, false, null, "unrelated"));
  expect(screen.queryByTestId("frame-assistant")).toBeNull();
  expect(screen.queryByTestId("frame-user")).toBeNull();
  expect(container.querySelectorAll("time")).toHaveLength(3);
});

it.each(["assistant", "user"] as const)(
  "keeps native %s messages and actions if a provider frame fails",
  (role) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const view = transcript(() => {
        throw new Error("Bad message frame");
      });
      const { container } = render(
        view([
          conversationRow({
            threadId: tool.threadId,
            id:
              role === "user"
                ? tool.threadId + ":provider-input:fallback"
                : "fallback",
            role,
            text: "Still here",
            seq: 9,
          }),
        ]),
      );
      expect(screen.getByText("Still here")).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Message actions" }),
      ).toBeTruthy();
      expect(container.querySelector("time")).toBeTruthy();
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  },
);

it("does not let an unrelated icon override change the thread's display", () => {
  const view = transcript();
  const { container } = render(view([tool], false, null, "another-owner"));
  expect(
    container.querySelector('[data-timeline-row-id="read"]'),
  ).not.toBeNull();
  expect(
    container.querySelector('[data-timeline-row-id="activity:read"]'),
  ).toBeNull();
});

it("shows the harness script description instead of the nested command and step count", () => {
  const view = transcript();
  const description = "Checking disk usage on bee";
  const script = {
    toolName: "codemode",
    toolArgs: { code: "return await tools.bash({command:'du -sh'})" },
    presentation: {
      icon: { glyph: "Code" },
      label: { pending: description, completed: description },
    },
  };
  const { container, rerender } = render(
    view(
      [thought, toolRow({ ...script, status: "pending", durationMs: null })],
      true,
    ),
  );
  const disclosure = screen.getByRole("button", {
    name: /^Checking disk usage on bee/,
  });
  const nested = {
    ...delegationRow({
      status: "pending",
      durationMs: null,
      childRows: [commandRow({ command: "du -sh", status: "pending" })],
    }),
    ...script,
  };
  rerender(view([thought, nested], true));
  expect(
    screen.getByRole("button", { name: /^Checking disk usage on bee/ }),
  ).toBe(disclosure);
  expect(container.textContent).not.toMatch(/Running a command|steps|du -sh/);
  const finding = conversationRow({
    text: "Logs are taking most of the space.",
    seq: 9,
  });
  rerender(view([thought, nested, finding], true));
  expect(
    screen.getByRole("button", { name: /^Checking disk usage on bee/ }),
  ).toBe(disclosure);
  expect(container.textContent).toContain("Logs are taking most of the space.");
  expect(container.textContent).not.toMatch(/Worked|Working/);
  expect(
    compactTimeline({
      rows: [thought, nested, finding],
      threadId: tool.threadId,
      working: true,
      activeThinking: null,
    }).showsWorking,
  ).toBe(true);
  rerender(
    view([
      thought,
      {
        ...nested,
        status: "completed",
        completedAt: nested.startedAt + 16000,
        childRows: null,
      },
      reply,
    ]),
  );
  expect(
    screen.getByRole("button", { name: /^Checking disk usage on bee/ }),
  ).toBe(disclosure);
  expect(container.textContent).not.toContain("steps");
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
});

it("opens a single script directly without a duplicate description button", async () => {
  const view = transcript();
  const row = {
    ...delegationRow({
      toolName: "codemode",
      childRows: [commandRow({ command: "du -sh" })],
    }),
    toolArgs: { code: "return 42;" },
    presentation: {
      icon: { glyph: "Code" },
      label: { pending: "Measuring storage", completed: "Measuring storage" },
    },
  };
  render(view([row]));
  const name = /^Measuring storage/;
  fireEvent.click(screen.getByRole("button", { name }));
  expect(await screen.findByRole("button", { name: /du -sh/ })).toBeTruthy();
  expect(screen.getAllByRole("button", { name })).toHaveLength(1);
});

it("updates the compact label to the latest script and keeps the work expandable", () => {
  const view = transcript();
  const script = (id: string, description: string) =>
    toolRow({
      id,
      toolName: "codemode",
      status: "pending",
      presentation: {
        icon: { glyph: "Code" },
        label: { pending: description, completed: description },
      },
    });
  const first = script("one", "Listing machines");
  const second = script("two", "Checking available storage");
  const { rerender } = render(view([first], true));
  const disclosure = screen.getByRole("button", { name: /^Listing machines/ });
  const finished = { ...first, status: "completed" as const };
  rerender(view([finished, second], true));
  expect(
    screen.getByRole("button", { name: /^Checking available storage/ }),
  ).toBe(disclosure);
  const done = [finished, { ...second, status: "completed" as const }];
  rerender(view(done, true));
  expect(disclosure.textContent).toContain("Checking available storage");
  expect(disclosure.textContent).not.toMatch(/Working|steps/);
  rerender(
    view(done, true, {
      id: "next",
      text: "Private details",
      startedAt: 4000,
      updatedAt: 5000,
    }),
  );
  expect(disclosure.textContent).toContain("Checking available storage");
  expect(disclosure.textContent).not.toMatch(/Thinking|steps|Private details/);
  fireEvent.click(disclosure);
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(
    screen.getByRole("button", { name: /^Listing machines/ }),
  ).toBeTruthy();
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
      .getByRole("button", { name: /^Reading files…/ })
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

it("only lets the owning provider replace a user message inside the native bubble", () => {
  const view = transcript(({ message, messageSeq, Original }) =>
    message.role === "user" && messageSeq !== 3 ? (
      <Original>
        <b>Updated {messageSeq}</b>
      </Original>
    ) : (
      <Original />
    ),
  );
  const rows = [
    conversationRow({
      threadId: tool.threadId,
      seq: 1,
      id: "local",
      role: "user",
      text: "Local",
    }),
    conversationRow({
      threadId: tool.threadId,
      seq: 2,
      id: tool.threadId + ":provider-input:remote",
      role: "user",
      initiator: "user",
      text: "Original",
    }),
    conversationRow({
      threadId: tool.threadId,
      seq: 3,
      id: tool.threadId + ":provider-input:keep",
      role: "user",
      initiator: "user",
      text: "Unchanged",
    }),
    conversationRow({
      threadId: tool.threadId,
      seq: 4,
      id: "reply",
      role: "assistant",
      text: "Answer",
    }),
  ];
  const { rerender } = render(view(rows));
  expect(
    screen.getByText("Updated 2").closest("[data-message-column]"),
  ).toBeTruthy();
  expect(screen.getByText("Updated 1")).toBeTruthy();
  expect(screen.queryByText("Local")).toBeNull();
  expect(screen.getByText("Unchanged")).toBeTruthy();
  expect(screen.getByText("Answer")).toBeTruthy();
  expect(document.querySelectorAll("[data-message-column]")).toHaveLength(4);
  expect(screen.queryByText("Original")).toBeNull();
  expect(
    screen.getAllByRole("button", { name: "Message actions" }),
  ).toHaveLength(4);
  rerender(view(rows, false, null, "other"));
  expect(screen.getByText("Local")).toBeTruthy();
  expect(screen.getByText("Original")).toBeTruthy();
  expect(screen.queryByText("Updated 2")).toBeNull();
});
