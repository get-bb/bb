// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TimelineRow } from "@bb/server-contract";
import {
  currentPersonQueryKey,
  peopleQueryKey,
  systemConfigQueryKey,
} from "@/hooks/queries/query-keys";
import {
  conversationRow,
  systemRow,
} from "@/test/fixtures/thread-timeline-rows";
import { ThreadTimelineRows } from "./ThreadTimelineRows";

const people = [
  { id: "usr_me", name: "Sawyer", isOwner: true, removedAt: null },
  { id: "usr_maya", name: "Maya", isOwner: false, removedAt: null },
  { id: "usr_tom", name: "Tom", isOwner: false, removedAt: null },
];

function message(id: string, senderUserId: string, text: string): TimelineRow {
  return {
    ...conversationRow({ id, role: "user", text }),
    senderUserId,
  } as TimelineRow;
}

function note(id: string, senderUserId: string, detail: string): TimelineRow {
  return {
    ...systemRow({
      id,
      title: "Message to people here",
      detail,
      operationKind: "generic",
    }),
    senderUserId,
  } as TimelineRow;
}

function show(timelineRows: TimelineRow[]) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  queryClient.setQueryData(systemConfigQueryKey(), {
    experiments: { sharing: true },
  });
  queryClient.setQueryData(currentPersonQueryKey(), {
    person: people[0],
    several: true,
  });
  queryClient.setQueryData(peopleQueryKey(), { people });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ThreadTimelineRows
          timelineRows={timelineRows}
          threadRuntimeDisplayStatus="idle"
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function isOnTheRight(text: string): boolean {
  return (screen.getByText(text).closest(".group\\/message")?.classList ?? [])
    .toString()
    .includes("ml-auto");
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("puts other people on the left with their name, and me on the right without", () => {
  show([
    message("1", "usr_me", "Fix it"),
    message("2", "usr_maya", "And test"),
  ]);
  expect(isOnTheRight("Fix it")).toBe(true);
  expect(isOnTheRight("And test")).toBe(false);
  expect(screen.getByText("Maya")).toBeTruthy();
  expect(screen.queryByText("Sawyer")).toBeNull();
});

it("names a person once for messages in a row", () => {
  show([
    message("1", "usr_maya", "One"),
    message("2", "usr_maya", "Two"),
    message("3", "usr_tom", "Three"),
    message("4", "usr_maya", "Four"),
  ]);
  expect(screen.getAllByText("Maya")).toHaveLength(2);
  expect(screen.getAllByText("Tom")).toHaveLength(1);
  expect(screen.getByText("Tom").className).not.toBe(
    screen.getAllByText("Maya")[0]?.className,
  );
});

it("says that a note is for people, also right after a message to the agent", () => {
  show([
    message("1", "usr_maya", "For the agent"),
    note("2", "usr_maya", "For you all"),
    note("3", "usr_me", "Thanks"),
  ]);
  expect(screen.getAllByText("Maya")).toHaveLength(2);
  expect(screen.getByText("To people here")).toBeTruthy();
  expect(isOnTheRight("For you all")).toBe(false);
  expect(isOnTheRight("Thanks")).toBe(true);
});
