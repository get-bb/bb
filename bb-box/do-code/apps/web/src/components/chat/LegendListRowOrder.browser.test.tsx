import "~/index.css";

import { LegendList } from "@legendapp/list/react";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { act, render } from "../../../test/render";

// The timeline is a LegendList. After a scroll it puts its rows back in DOM order, half a
// second later. Without Element.moveBefore (WebKit today), a move takes the row out of the
// document for a moment, which closes an open popover in it: a plan's open menu closed under
// the pointer. These tests run as WebKit would, with moveBefore taken away.

const rows = Array.from({ length: 60 }, (_, index) => index);

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function scrollTo(element: HTMLElement, top: number) {
  await act(async () => {
    element.scrollTop = top;
    element.dispatchEvent(new Event("scroll"));
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  });
}

/** The rows' numbers, in the order their elements stand in the document. */
function domOrder(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>("[data-row]")].map((row) =>
    Number(row.dataset["row"]),
  );
}

const sorted = (numbers: number[]) =>
  numbers.every((n, i) => i === 0 || numbers[i - 1]! < n);

async function list() {
  const screen = await render(
    <LegendList
      data={rows}
      keyExtractor={(row) => String(row)}
      recycleItems={false}
      estimatedItemSize={40}
      style={{ height: 300 }}
      renderItem={({ item }) => (
        <div data-row={item} style={{ height: 40 }}>
          Row {item}
          <div popover="manual" data-menu={item}>
            Menu of row {item}
          </div>
        </div>
      )}
    />,
  );
  const viewport = screen.container.firstElementChild as HTMLElement;
  // To the end and back: the rows the list reuses at the top now stand out of order.
  await scrollTo(viewport, viewport.scrollHeight);
  await act(() => wait(800));
  await scrollTo(viewport, 0);
  expect(
    sorted(domOrder(screen.container)),
    "rows out of order after the scroll",
  ).toBe(false);
  return screen;
}

describe("LegendList's rows put back in order", () => {
  let moveBefore: PropertyDescriptor | undefined;
  beforeEach(() => {
    moveBefore = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "moveBefore",
    );
    Reflect.deleteProperty(Element.prototype, "moveBefore");
  });
  afterEach(() => {
    if (moveBefore)
      Object.defineProperty(Element.prototype, "moveBefore", moveBefore);
  });

  it("keep an open popover open, and are put in order once it closes", async () => {
    await using screen = await list();
    const menus = [
      ...screen.container.querySelectorAll<HTMLElement>("[data-menu]"),
    ];
    for (const menu of menus) menu.showPopover();
    await act(() => wait(800));
    // A row the list let go of (out of its draw distance) takes its menu with it; every row
    // still there keeps its menu open.
    const kept = menus.filter((menu) => menu.isConnected);
    expect(kept.length).toBeGreaterThan(5);
    const closed = kept.filter((menu) => !menu.matches(":popover-open"));
    expect(closed.map((menu) => menu.dataset["menu"])).toEqual([]);
    expect(sorted(domOrder(screen.container))).toBe(false);
    for (const menu of kept) menu.hidePopover();
    await act(() => wait(800));
    expect(sorted(domOrder(screen.container))).toBe(true);
  });

  it("keep focus where it is, and are put in order once it leaves", async () => {
    await using screen = await list();
    // A row the sort would move: one before a row with a lower number.
    const order = domOrder(screen.container);
    const moved = order.find((n, i) =>
      order.slice(i + 1).some((later) => later < n),
    )!;
    const row = screen.container.querySelector<HTMLElement>(
      `[data-row="${moved}"]`,
    )!;
    row.tabIndex = -1;
    row.focus();
    await act(() => wait(800));
    expect(document.activeElement).toBe(row);
    row.blur();
    await act(() => wait(800));
    expect(sorted(domOrder(screen.container))).toBe(true);
  });
});
