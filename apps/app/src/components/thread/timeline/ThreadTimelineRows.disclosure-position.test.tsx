// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { BottomAnchoredScrollBody } from "@/components/ui/bottom-anchored-scroll-body";
import { installFakeFlowLayout } from "@/test/fake-flow-layout";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  commandRow,
  turnRow,
  conversationRow,
  fileChangeRow,
} from "@/test/fixtures/thread-timeline-rows";
import { ThreadTimelineRows } from "./ThreadTimelineRows";

afterEach(cleanup);

it.each(["file", "command"])(
  "keeps the %s toggle in place while reading past the start of its group",
  (kind) => {
    const files = kind === "file";
    const rows = files
      ? [
          fileChangeRow({ id: "cart", seq: 1, path: "cart.ts" }),
          fileChangeRow({ id: "tests", seq: 2, path: "cart.test.ts" }),
        ]
      : [
          turnRow({
            id: "turn",
            seq: 1,
            children: [
              conversationRow({
                id: "intro",
                seq: 1,
                text: "Checking the tests.",
              }),
              commandRow({
                id: "tests",
                seq: 2,
                command: "pnpm test",
                output: "Success",
              }),
            ],
          }),
        ];
    const layout = installFakeFlowLayout({
      scrollElement: () =>
        document.querySelector<HTMLElement>("[data-page-scroll-viewport]"),
      viewportHeight: 500,
      heightOf: (element) => {
        if (element.matches("button[aria-expanded]")) return 22;
        if (element.matches('[data-timeline-row-id="intro"]')) return 280;
        if (
          element.matches(
            '[data-timeline-row-id="cart"], [data-timeline-row-id="tests"]',
          )
        ) {
          return element.querySelector('button[aria-expanded="true"]')
            ? 300
            : 22;
        }
        if (element.matches('[data-timeline-row-id="reply"]')) return 800;
        return null;
      },
    });
    const { wrapper: Wrapper } = createQueryClientTestHarness();
    try {
      render(
        <MemoryRouter>
          <Wrapper>
            <BottomAnchoredScrollBody footer={null} maxWidthClassName="">
              <ThreadTimelineRows
                initialExpanded={new Set(["turn"])}
                timelineRows={[
                  ...rows,
                  conversationRow({
                    id: "reply",
                    seq: 3,
                    text: "Tests passed.",
                  }),
                ]}
                threadRuntimeDisplayStatus="idle"
              />
            </BottomAnchoredScrollBody>
          </Wrapper>
        </MemoryRouter>,
      );
      if (files) {
        fireEvent.click(screen.getByText("Edited 2 files"));
        fireEvent.click(screen.getByRole("button", { name: /cart\.ts/ }));
      }
      act(() => layout.frame());
      act(() => layout.userScrollTo(170));
      const toggle = screen.getByRole("button", {
        name: files ? /cart\.test\.ts/ : /pnpm test/,
      });
      const reply = screen.getByText("Tests passed.");
      const before = layout.topOf(toggle);
      const replyBefore = layout.topOf(reply);
      expect(
        layout.topOf(
          screen.getByText(files ? "Edited 2 files" : "Checking the tests."),
        ),
      ).toBeLessThan(0);
      expect(before).toBeGreaterThan(0);
      expect(replyBefore).toBeLessThan(500);
      fireEvent.click(toggle);
      act(() => layout.frame());
      expect(layout.topOf(toggle)).toBe(before);
      expect(layout.topOf(reply)).toBeGreaterThan(replyBefore);
    } finally {
      layout.restore();
    }
  },
);
