// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
} from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { usePierreLineSelectionActions } from "./PierreLineSelectionActions";

afterEach(cleanup);

it.each(["source", "diff"])(
  "dismisses a %s gutter selection only when its own panel scrolls",
  (kind) => {
    const { container: timeline } = render(null);
    const { container: panel } = render(null);
    const child = document.createElement("div");
    panel.append(child);
    const containerRef = { current: kind === "source" ? panel : child };
    const scroller = kind === "source" ? child : panel;
    const { result } = renderHook(() =>
      usePierreLineSelectionActions({
        containerRef,
        enabled: true,
        buildSelectionText: () => "src/invoice.ts:14-15\nselected lines",
        onSelectionAddToChat: () => {},
      }),
    );
    const range = { start: 14, end: 15 };
    act(() => result.current.onGutterUtilityClick(range));
    render(result.current.menu);

    for (let i = 0; i < 3; i++) fireEvent.scroll(timeline);
    expect(result.current.selectedRange).toEqual(range);
    fireEvent.scroll(scroller);
    expect(result.current.selectedRange).toBeNull();
  },
);

it("anchors Add to chat in the selected split column when Pierre marks both sides", () => {
  const container = document.createElement("div");
  const diff = document.createElement("diffs-container");
  container.append(diff);
  const root = diff.shadowRoot ?? diff.attachShadow({ mode: "open" });
  for (const [side, left] of [
    ["deletions", 60],
    ["additions", 520],
  ] as const) {
    const column = document.createElement("code");
    column.setAttribute(`data-${side}`, "");
    const line = document.createElement("div");
    line.dataset.line = "28";
    line.dataset.selectedLine = "last";
    line.getBoundingClientRect = () => new DOMRect(left, 400, 400, 18);
    column.append(line);
    root.append(column);
  }

  const { result } = renderHook(() =>
    usePierreLineSelectionActions({
      containerRef: { current: container },
      enabled: true,
      buildSelectionText: () => "+added lines",
    }),
  );
  act(() => {
    result.current.onGutterUtilityClick({
      start: 26,
      end: 28,
      side: "additions",
    });
  });
  expect(result.current.menu).toMatchObject({
    props: { selection: { anchorPoint: { x: 592, y: 418 } } },
  });
});
