// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  commandRow,
  conversationRow,
  turnRow,
} from "@/test/fixtures/thread-timeline-rows";
import { ThreadTimelineRows } from "./ThreadTimelineRows";
import {
  estimateTimelineRowIntrinsicBlockSizePx,
  TOP_LEVEL_TIMELINE_ROW_CONTAINMENT_CLASS_NAME,
  TOP_LEVEL_TIMELINE_ROW_INTRINSIC_SIZE_CLASS_NAME,
  TOP_LEVEL_TIMELINE_ROW_LAYOUT_CONTAINMENT_CLASS_NAME,
  topLevelTimelineRowClassName,
} from "./timeline-row-containment";

function stubScrollAnchoring(supported: boolean): void {
  vi.stubGlobal("CSS", {
    supports: (property: string, value: string) =>
      supported && property === "overflow-anchor" && value === "none",
  });
}

function stubIPhoneSafari(): void {
  vi.stubGlobal("navigator", {
    ...navigator,
    maxTouchPoints: 5,
    platform: "iPhone",
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
  });
}

function stubDesktopSafari(): void {
  vi.stubGlobal("navigator", {
    ...navigator,
    maxTouchPoints: 0,
    platform: "MacIntel",
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
  });
}

beforeEach(() => {
  stubScrollAnchoring(true);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function rowWrapper(container: HTMLElement, rowId: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(
    `[data-timeline-row-id="${rowId}"]`,
  );
  if (element === null) {
    throw new Error(`row ${rowId} did not render`);
  }
  return element;
}

function nextAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}

describe("ThreadTimelineRows row containment", () => {
  it("contains top-level row wrappers from their first render and arms content-visibility after their first layout, except the live last row until a row follows it", async () => {
    const rows = [
      conversationRow({
        id: "user_1",
        role: "user",
        text: "Please look into the flaky test.",
        seq: 1,
      }),
      turnRow({
        id: "turn_1",
        status: "completed",
        children: [
          commandRow({ id: "cmd_nested", command: "pnpm test", seq: 2 }),
          conversationRow({
            id: "assistant_nested",
            role: "assistant",
            text: "Nested answer.",
            seq: 3,
          }),
        ],
      }),
      conversationRow({
        id: "assistant_1",
        role: "assistant",
        text: "x".repeat(600),
        seq: 4,
      }),
    ];
    const view = render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>
          <ThreadTimelineRows
            threadId="thr_main"
            timelineRows={rows}
            threadRuntimeDisplayStatus="idle"
            initialExpanded={new Set(["turn_1"])}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    const firstRenderClassNames = [
      TOP_LEVEL_TIMELINE_ROW_INTRINSIC_SIZE_CLASS_NAME,
      TOP_LEVEL_TIMELINE_ROW_CONTAINMENT_CLASS_NAME,
    ];
    const liveClassNames = [TOP_LEVEL_TIMELINE_ROW_INTRINSIC_SIZE_CLASS_NAME];
    for (const rowId of ["user_1", "turn_1"]) {
      expect(
        Array.from(rowWrapper(view.container, rowId).classList).sort(),
      ).toEqual([...firstRenderClassNames].sort());
    }
    expect(
      Array.from(rowWrapper(view.container, "assistant_1").classList),
    ).toEqual(liveClassNames);

    await act(nextAnimationFrame);
    expect(
      Array.from(rowWrapper(view.container, "turn_1").classList).sort(),
    ).toEqual([...firstRenderClassNames].sort());
    await act(nextAnimationFrame);
    const armedClassNames = [
      "max-md:[content-visibility:auto]",
      ...firstRenderClassNames,
    ];
    for (const rowId of ["user_1", "turn_1"]) {
      expect(
        Array.from(rowWrapper(view.container, rowId).classList).sort(),
      ).toEqual([...armedClassNames].sort());
    }
    expect(
      Array.from(rowWrapper(view.container, "assistant_1").classList),
    ).toEqual(liveClassNames);

    rowWrapper(view.container, "turn_1").classList.add("bb-search-flash");
    const followed = [
      ...rows,
      conversationRow({
        id: "user_2",
        role: "user",
        text: "Thanks.",
        seq: 5,
      }),
    ];
    view.rerender(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>
          <ThreadTimelineRows
            threadId="thr_main"
            timelineRows={followed}
            threadRuntimeDisplayStatus="active"
            initialExpanded={new Set(["turn_1"])}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(
      rowWrapper(view.container, "turn_1").classList.contains(
        "bb-search-flash",
      ),
    ).toBe(true);
    expect(
      rowWrapper(view.container, "turn_1").classList.contains(
        "max-md:[content-visibility:auto]",
      ),
    ).toBe(true);
    expect(
      Array.from(rowWrapper(view.container, "assistant_1").classList).sort(),
    ).toEqual([...firstRenderClassNames].sort());
    expect(Array.from(rowWrapper(view.container, "user_2").classList)).toEqual(
      liveClassNames,
    );
    await act(nextAnimationFrame);
    await act(nextAnimationFrame);
    expect(
      Array.from(rowWrapper(view.container, "assistant_1").classList).sort(),
    ).toEqual([...armedClassNames].sort());

    expect(rowWrapper(view.container, "cmd_nested").className).toBe("");
    expect(rowWrapper(view.container, "assistant_nested").className).toBe("");
    expect(rowWrapper(view.container, "assistant_nested").style.length).toBe(0);

    expect(rowWrapper(view.container, "turn_1").style.length).toBe(0);
    expect(
      rowWrapper(view.container, "assistant_1").style.containIntrinsicBlockSize,
    ).toBe(`auto ${estimateTimelineRowIntrinsicBlockSizePx(rows[2]!)}px`);
    expect(estimateTimelineRowIntrinsicBlockSizePx(rows[2]!)).toBeGreaterThan(
      estimateTimelineRowIntrinsicBlockSizePx(rows[0]!) ?? Number.NaN,
    );
  });

  it.each([
    { anchoring: "when it reports CSS scroll anchoring", supported: true },
    { anchoring: "without CSS scroll anchoring", supported: false },
  ])(
    "contains settled plain conversation rows with layout and style only on iOS WebKit $anchoring, never paint containment or content-visibility",
    async ({ supported }) => {
      stubScrollAnchoring(supported);
      stubIPhoneSafari();
      const rows = [
        conversationRow({
          id: "user_1",
          role: "user",
          text: "Please look into the flaky test.",
          seq: 1,
        }),
        turnRow({
          id: "turn_1",
          status: "completed",
          children: [
            conversationRow({
              id: "assistant_nested",
              role: "assistant",
              text: "Nested answer.",
              seq: 2,
            }),
          ],
        }),
        conversationRow({
          id: "assistant_table",
          role: "assistant",
          text: "| Case | Result |\n| --- | --- |\n| wide | table |",
          seq: 3,
        }),
        conversationRow({
          id: "assistant_fence",
          role: "assistant",
          text: "Run this:\n\n```sh\npnpm test\n```",
          seq: 4,
        }),
        conversationRow({
          id: "assistant_indented",
          role: "assistant",
          text: "Run this:\n\n    pnpm test --filter=@bb/app\n\nThen retry.",
          seq: 5,
        }),
        conversationRow({
          id: "assistant_tab_indented",
          role: "assistant",
          text: "Run this:\n\n\tpnpm test --filter=@bb/app\n\nThen retry.",
          seq: 6,
        }),
        conversationRow({
          id: "assistant_html",
          role: "assistant",
          text: "<details><summary>Log</summary>output</details>",
          seq: 7,
        }),
        conversationRow({
          id: "assistant_directive",
          role: "assistant",
          text: "::plugin-card{id=1}",
          seq: 8,
        }),
        conversationRow({
          id: "user_pending",
          role: "user",
          text: "One more thing.",
          seq: 9,
          turnRequest: { isGrouped: false, kind: "message", status: "pending" },
        }),
        conversationRow({
          id: "assistant_plain",
          role: "assistant",
          text: "The flake comes from a shared temp directory.",
          seq: 10,
        }),
        conversationRow({
          id: "assistant_live",
          role: "assistant",
          text: "Fixed.",
          seq: 11,
        }),
      ];
      const view = render(
        <MemoryRouter>
          <QueryClientProvider client={new QueryClient()}>
            <ThreadTimelineRows
              threadId="thr_main"
              timelineRows={rows}
              threadRuntimeDisplayStatus="idle"
              initialExpanded={new Set(["turn_1"])}
            />
          </QueryClientProvider>
        </MemoryRouter>,
      );
      const classesOf = (rowId: string) =>
        Array.from(rowWrapper(view.container, rowId).classList).sort();
      const layoutContained = [
        TOP_LEVEL_TIMELINE_ROW_INTRINSIC_SIZE_CLASS_NAME,
        TOP_LEVEL_TIMELINE_ROW_LAYOUT_CONTAINMENT_CLASS_NAME,
      ].sort();
      const uncontained = [TOP_LEVEL_TIMELINE_ROW_INTRINSIC_SIZE_CLASS_NAME];
      const expectWebKitClasses = () => {
        for (const rowId of ["user_1", "assistant_plain"]) {
          expect(classesOf(rowId)).toEqual(layoutContained);
        }
        for (const rowId of [
          "turn_1",
          "assistant_table",
          "assistant_fence",
          "assistant_indented",
          "assistant_tab_indented",
          "assistant_html",
          "assistant_directive",
          "user_pending",
          "assistant_live",
        ]) {
          expect(classesOf(rowId)).toEqual(uncontained);
        }
        expect(rowWrapper(view.container, "assistant_nested").className).toBe(
          "",
        );
        for (const wrapper of view.container.querySelectorAll<HTMLElement>(
          "[data-timeline-row-id]",
        )) {
          expect(wrapper.className).not.toContain("paint");
          expect(wrapper.className).not.toContain("content-visibility");
        }
      };

      expectWebKitClasses();
      for (const rowId of ["assistant_indented", "assistant_tab_indented"]) {
        expect(
          rowWrapper(view.container, rowId).querySelector("code"),
        ).not.toBeNull();
      }
      await act(nextAnimationFrame);
      await act(nextAnimationFrame);
      await act(nextAnimationFrame);
      expectWebKitClasses();
      expect(
        view.container.querySelectorAll("[data-timeline-row-id]"),
      ).toHaveLength(rows.length + 1);
      expect(
        view.container.querySelector("[data-timeline-window-spacer]"),
      ).toBeNull();
      expect(TOP_LEVEL_TIMELINE_ROW_LAYOUT_CONTAINMENT_CLASS_NAME).toBe(
        "max-md:[contain:layout_style]",
      );
    },
  );

  it("leaves a streaming conversation row uncontained on iOS WebKit until it settles", () => {
    stubScrollAnchoring(false);
    stubIPhoneSafari();
    const row = conversationRow({
      id: "assistant_streaming",
      role: "assistant",
      text: "Still writing",
      seq: 1,
    });
    expect(
      topLevelTimelineRowClassName(row, { live: false, streaming: true }),
    ).toBe(TOP_LEVEL_TIMELINE_ROW_INTRINSIC_SIZE_CLASS_NAME);
    expect(
      topLevelTimelineRowClassName(row, { live: false, streaming: false }),
    ).toBe(
      `${TOP_LEVEL_TIMELINE_ROW_INTRINSIC_SIZE_CLASS_NAME} ${TOP_LEVEL_TIMELINE_ROW_LAYOUT_CONTAINMENT_CLASS_NAME}`,
    );
  });

  it("keeps compact desktop Safari without CSS scroll anchoring on its existing uncontained path", async () => {
    stubScrollAnchoring(false);
    stubDesktopSafari();
    const plain = conversationRow({
      id: "assistant_plain",
      role: "assistant",
      text: "The flake comes from a shared temp directory.",
      seq: 1,
    });
    expect(
      topLevelTimelineRowClassName(plain, { live: false, streaming: false }),
    ).toBe(TOP_LEVEL_TIMELINE_ROW_INTRINSIC_SIZE_CLASS_NAME);

    const rows = [
      conversationRow({
        id: "user_1",
        role: "user",
        text: "Please look into the flaky test.",
        seq: 1,
      }),
      { ...plain, seq: 2 },
      conversationRow({
        id: "assistant_live",
        role: "assistant",
        text: "Fixed.",
        seq: 3,
      }),
    ];
    const view = render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>
          <ThreadTimelineRows
            threadId="thr_main"
            timelineRows={rows}
            threadRuntimeDisplayStatus="idle"
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    await act(nextAnimationFrame);
    await act(nextAnimationFrame);
    for (const rowId of ["user_1", "assistant_plain", "assistant_live"]) {
      expect(Array.from(rowWrapper(view.container, rowId).classList)).toEqual([
        TOP_LEVEL_TIMELINE_ROW_INTRINSIC_SIZE_CLASS_NAME,
      ]);
    }
  });
});
