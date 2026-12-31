// @vitest-environment jsdom

import { cleanup, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { appToast } from "@/components/ui/app-toast";
import { threadQueryKey } from "@/hooks/queries/query-keys";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import { sdk } from "@/lib/sdk";
import { conversationRow, turnRow } from "@/test/fixtures/thread-timeline-rows";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { ThreadTimelineRows } from "./ThreadTimelineRows";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("reveals a search hit in deferred turn details without reporting it missing", async () => {
  const toast = vi.spyOn(appToast, "message").mockReturnValue("toast-1");
  const threadId = "thr_main";
  const turnId = "turn_1";
  const turn = turnRow({
    id: "summary",
    threadId,
    turnId,
    sourceSeqStart: 10,
    sourceSeqEnd: 20,
    children: null,
  });
  vi.spyOn(sdk.threads, "timelineTurnSummaryDetails").mockResolvedValue({
    olderCursor: null,
    rows: [
      conversationRow({
        id: "hit",
        threadId,
        turnId,
        sourceSeqStart: 12,
        text: "Checking the build.",
      }),
    ],
  });
  const { wrapper, queryClient } = createQueryClientTestHarness({
    queries: { staleTime: Infinity },
  });
  queryClient.setQueryData(
    threadQueryKey(threadId),
    makeThreadResponse({ id: threadId }),
  );
  const { container } = render(
    <MemoryRouter
      initialEntries={[
        {
          pathname: "/thread",
          state: { searchMessageSeq: 12, searchThreadId: threadId },
        },
      ]}
    >
      <ThreadTimelineRows
        threadId={threadId}
        timelineRows={[turn]}
        threadRuntimeDisplayStatus="idle"
      />
    </MemoryRouter>,
    { wrapper },
  );

  await waitFor(() =>
    expect(
      container.querySelector('[data-timeline-row-id="hit"].bb-search-flash'),
    ).not.toBeNull(),
  );
  expect(
    container.querySelector('[data-timeline-row-id="summary"].bb-search-flash'),
  ).toBeNull();
  expect(
    container.querySelector<HTMLElement>('[data-timeline-row-list="top-level"]')
      ?.style.visibility,
  ).not.toBe("hidden");
  expect(toast).not.toHaveBeenCalled();
});
