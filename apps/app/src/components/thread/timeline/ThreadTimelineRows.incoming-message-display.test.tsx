// @vitest-environment jsdom

import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import type { ThreadIncomingMessageDisplay } from "@bb/domain";
import type { TimelineRow } from "@bb/server-contract";
import { collectMessageActionRegistration } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { setPluginLogoUrls } from "@/lib/plugin-logos";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { conversationRow, turnRow } from "@/test/fixtures/thread-timeline-rows";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { ThreadTimelineRows } from "./ThreadTimelineRows";

const THREAD_ID = "thr_captain";
const REPORT_FIRST_LINE =
  "[tasks] BB-3 Final: re-review complete, see https://example.com/pr/8";
const WAKE_MENTION = "@thread:thr_a820";
const WAKE_SOURCE_LINE = `[captain] ${WAKE_MENTION} answered "Wakes too"`;
const WAKE_FIRST_LINE = '[captain] a820 answered "Wakes too"';
const NESTED_FIRST_LINE = "Rebased onto main and pushed";
const NOTE_LINE = "Disk usage is back under 80%";

function wakeRow(): TimelineRow {
  const row = conversationRow({
    id: "wake",
    role: "user",
    initiator: "user",
    originPluginId: "captain",
    presentation: "notification",
    text: `${WAKE_SOURCE_LINE}\n\nApply the answer to BB-42.`,
    threadId: THREAD_ID,
    turnId: "t2",
    seq: 6,
  });
  if (row.role !== "user") throw new Error("wake must be a user row");
  const start = WAKE_SOURCE_LINE.indexOf(WAKE_MENTION);
  return {
    ...row,
    mentions: [
      {
        start,
        end: start + WAKE_MENTION.length,
        resource: { kind: "thread", threadId: "thr_a820", label: "a820" },
      },
    ],
  };
}

function rows(): TimelineRow[] {
  return [
    conversationRow({
      id: "report",
      role: "user",
      initiator: "agent",
      senderThreadId: "thr_crew",
      text: `[bb message from thread:thr_crew]\n\n${REPORT_FIRST_LINE}\n\nBranch scott/bb-3, head abc123.`,
      threadId: THREAD_ID,
      turnId: "t1",
      seq: 1,
    }),
    turnRow({
      id: "worked_t1",
      turnId: "t1",
      threadId: THREAD_ID,
      sourceSeqStart: 2,
      sourceSeqEnd: 4,
      summaryCount: 2,
      children: [
        conversationRow({
          id: "nested_report",
          role: "user",
          initiator: "agent",
          senderThreadId: "thr_crew_b",
          text: `[bb message from thread:thr_crew_b]\n\n${NESTED_FIRST_LINE}\n\nNested body line.`,
          threadId: THREAD_ID,
          turnId: "t1",
          seq: 3,
          turnRequest: { isGrouped: false, kind: "steer", status: "accepted" },
        }),
      ],
    }),
    conversationRow({
      id: "reply_t1",
      role: "assistant",
      text: "BB-3 is ready to merge.",
      threadId: THREAD_ID,
      turnId: "t1",
      seq: 5,
    }),
    wakeRow(),
    conversationRow({
      id: "relayed",
      role: "user",
      initiator: "user",
      originPluginId: "bulk-reply",
      text: "Please rebase onto main.",
      threadId: THREAD_ID,
      turnId: "t3",
      seq: 7,
    }),
    conversationRow({
      id: "typed",
      role: "user",
      initiator: "user",
      text: "Merge it.",
      threadId: THREAD_ID,
      turnId: "t4",
      seq: 8,
    }),
    conversationRow({
      id: "automation",
      role: "user",
      initiator: "user",
      originPluginId: "automations",
      presentation: "notification",
      text: "[bb automation due:auto_1] Daily triage\n\nCheck open tasks.",
      threadId: THREAD_ID,
      turnId: "t5",
      seq: 9,
    }),
    conversationRow({
      id: "note",
      role: "user",
      initiator: "user",
      presentation: "notification",
      text: NOTE_LINE,
      threadId: THREAD_ID,
      turnId: "t6",
      seq: 10,
    }),
  ];
}

function renderThread(incomingMessageDisplay: ThreadIncomingMessageDisplay) {
  setPluginSlotRegistrations(
    "side-chat",
    makePluginRegistrationSet({
      messageActions: [
        collectMessageActionRegistration("slots.messageAction", {
          id: "reply-in-side-chat",
          title: "Reply in side chat",
          icon: "MessageSquare",
          run: () => {},
        }),
      ],
    }),
  );
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <RouteNavigationProvider>
          <ThreadTimelineRows
            incomingMessageDisplay={incomingMessageDisplay}
            unreadDividerPlacement={null}
            threadId={THREAD_ID}
            timelineRows={rows()}
            threadRuntimeDisplayStatus="idle"
            initialExpanded={new Set(["worked_t1"])}
          />
        </RouteNavigationProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function rowElement(container: HTMLElement, id: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(
    `[data-timeline-row-id="${id}"]`,
  );
  if (element === null) throw new Error(`row ${id} not rendered`);
  return element;
}

function compactHeader(row: HTMLElement, name: string): HTMLElement {
  return within(row).getByRole("button", { name });
}

function headerButton(row: Element): HTMLButtonElement {
  const button = row.querySelector<HTMLButtonElement>("button[aria-expanded]");
  if (button === null) throw new Error("row has no header button");
  return button;
}

function hasMessageActions(row: Element): boolean {
  return row.querySelector('[aria-label="Message actions"]') !== null;
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  setPluginLogoUrls(new Map());
});

describe("ThreadTimelineRows incoming message display", () => {
  it("shows a crew report as one plain line named for its sender", () => {
    const { container } = renderThread("compact");
    const report = rowElement(container, "report");
    const header = compactHeader(
      report,
      `Message from Agent: ${REPORT_FIRST_LINE}`,
    );

    expect(within(header).getByText("Agent")).toBeTruthy();
    expect(within(header).getByText(REPORT_FIRST_LINE)).toBeTruthy();
    expect(
      header.querySelector("a, button, [role='button'], [tabindex]"),
    ).toBeNull();
    expect(report.textContent).not.toContain("head abc123");
  });

  it("expands a report to its sender and the whole message", () => {
    const { container } = renderThread("compact");
    const report = rowElement(container, "report");

    fireEvent.click(headerButton(report));

    expect(headerButton(report).getAttribute("aria-expanded")).toBe("true");
    expect(report.textContent).toContain("Message from");
    expect(report.textContent).toContain("Branch scott/bb-3, head abc123.");
    expect(
      within(report).getByRole("link", { name: "https://example.com/pr/8" }),
    ).toBeTruthy();
  });

  it("shows a plugin notification as one line led by the plugin's name", () => {
    setPluginLogoUrls(
      new Map([
        [
          "captain",
          {
            displayName: "Captain",
            icon: null,
            compactIconUrl: null,
            logoUrl: null,
            logoDarkUrl: null,
            icons: new Map(),
          },
        ],
      ]),
    );
    const { container } = renderThread("compact");
    const wake = rowElement(container, "wake");
    const header = compactHeader(
      wake,
      `Message from Captain: ${WAKE_FIRST_LINE}`,
    );

    expect(within(header).getByText("Captain")).toBeTruthy();
    expect(within(header).getByText(WAKE_FIRST_LINE)).toBeTruthy();
    expect(
      header.querySelector("a, button, [role='button'], [tabindex]"),
    ).toBeNull();
    expect(hasMessageActions(wake)).toBe(false);
    expect(wake.querySelector("[aria-label='Reply in side chat']")).toBeNull();

    fireEvent.click(header);
    expect(wake.textContent).toContain("Apply the answer to BB-42.");
  });

  it("names the sender of a report whose first line has no task key", () => {
    const { container } = renderThread("compact");
    const nested = rowElement(container, "nested_report");
    const header = compactHeader(
      nested,
      `Message from Agent: ${NESTED_FIRST_LINE}`,
    );

    expect(within(header).getByText("Agent")).toBeTruthy();
    expect(within(header).getByText(NESTED_FIRST_LINE)).toBeTruthy();
  });

  it("shows a one-line notification with no sender once, with nothing to expand", () => {
    const { container } = renderThread("compact");
    const note = rowElement(container, "note");

    expect(note.textContent?.split(NOTE_LINE).length).toBe(2);
    expect(within(note).queryByRole("button")).toBeNull();
    expect(hasMessageActions(note)).toBe(false);
  });

  it("keeps a message a plugin relayed for the user as a bubble with buttons", () => {
    const { container } = renderThread("compact");
    const relayed = rowElement(container, "relayed");

    expect(
      within(relayed).queryByRole("button", { name: /^Message from / }),
    ).toBeNull();
    expect(hasMessageActions(relayed)).toBe(true);
  });

  it("keeps typed messages and agent replies as they are", () => {
    const { container } = renderThread("compact");

    expect(hasMessageActions(rowElement(container, "typed"))).toBe(true);
    expect(hasMessageActions(rowElement(container, "reply_t1"))).toBe(true);
  });

  it("keeps the Worked for row and shows a steered report inside it as one line", () => {
    const { container } = renderThread("compact");

    const worked = rowElement(container, "worked_t1");
    const nested = rowElement(container, "nested_report");
    expect(worked.contains(nested)).toBe(true);

    fireEvent.click(headerButton(nested));
    expect(nested.textContent).toContain("Nested body line.");
  });

  it("shows an automation run sent as a notification as one line", () => {
    const { container } = renderThread("compact");
    const automation = rowElement(container, "automation");

    expect(headerButton(automation).textContent).toBe("Daily triage");
    expect(hasMessageActions(automation)).toBe(false);
  });

  it("changes nothing in full mode", () => {
    const { container } = renderThread("full");
    const wake = rowElement(container, "wake");
    const report = rowElement(container, "report");

    expect(
      within(container).queryByRole("button", {
        name: /^Message from \w+: /u,
      }),
    ).toBeNull();
    expect(wake.textContent).toContain("Apply the answer to BB-42.");
    expect(hasMessageActions(wake)).toBe(true);
    expect(report.textContent).toContain("Message from");
    expect(report.textContent).toContain(REPORT_FIRST_LINE);
    expect(hasMessageActions(rowElement(container, "typed"))).toBe(true);
  });
});
