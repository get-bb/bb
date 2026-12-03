// @vitest-environment jsdom

import type { ChromeSnapshot, ShellToPageEvent } from "@bb/mobile-bridge";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createNativeChromeStore,
  measureChromeSlot,
} from "./native-chrome-store";

const VIEW = { width: 390, height: 844, offsetLeft: 0, offsetTop: 0 };

function placeButton(rect: { x: number; y: number; size: number }) {
  const button = document.createElement("button");
  button.getBoundingClientRect = () =>
    DOMRect.fromRect({
      x: rect.x,
      y: rect.y,
      width: rect.size,
      height: rect.size,
    });
  document.body.append(button);
  return button;
}

describe("measureChromeSlot", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("reports the frame in visual-viewport coordinates while the keyboard shifts the page", () => {
    const button = placeButton({ x: 12, y: 120, size: 36 });
    const measured = measureChromeSlot(
      button,
      { ...VIEW, offsetTop: 52 },
      () => button,
    );
    expect(measured).toEqual({
      frame: { x: 12, y: 68, width: 36, height: 36 },
      hidden: false,
    });
  });

  it("hides a slot that a drawer or dialog covers", () => {
    const button = placeButton({ x: 12, y: 68, size: 36 });
    const drawer = document.createElement("div");
    document.body.append(drawer);
    expect(measureChromeSlot(button, VIEW, () => drawer).hidden).toBe(true);
  });

  it("hides a slot inside an inert subtree, off screen, or detached", () => {
    const inert = document.createElement("div");
    inert.setAttribute("inert", "");
    const covered = placeButton({ x: 12, y: 68, size: 36 });
    inert.append(covered);
    document.body.append(inert);
    expect(measureChromeSlot(covered, VIEW, () => covered).hidden).toBe(true);

    const offscreen = placeButton({ x: 400, y: 68, size: 36 });
    expect(measureChromeSlot(offscreen, VIEW, () => offscreen).hidden).toBe(
      true,
    );

    const detached = document.createElement("button");
    expect(measureChromeSlot(detached, VIEW, () => detached).hidden).toBe(true);
  });
});

describe("createNativeChromeStore", () => {
  let published: ChromeSnapshot[];
  let deliver: (event: ShellToPageEvent) => void;

  beforeEach(() => {
    published = [];
    deliver = () => undefined;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    document.elementFromPoint = (x: number, y: number) =>
      [...document.querySelectorAll("button")].find((button) => {
        const rect = button.getBoundingClientRect();
        return (
          x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
        );
      }) ?? null;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  function createStore() {
    return createNativeChromeStore({
      publish: (snapshot) => published.push(snapshot),
      subscribe: (listener) => {
        deliver = listener;
        return () => {
          deliver = () => undefined;
        };
      },
    });
  }

  it("publishes a snapshot only when what the shell draws changes", () => {
    const store = createStore();
    const handle = store.register("sidebar-toggle", {
      label: "Toggle sidebar",
      symbol: "sidebar.left",
      order: 0,
    });
    handle.setElement(placeButton({ x: 12, y: 68, size: 36 }));
    store.flush();
    store.flush();
    expect(published).toHaveLength(1);
    expect(published[0]?.items[0]).toMatchObject({
      id: "sidebar-toggle",
      hidden: false,
      frame: { x: 12, y: 68, width: 36, height: 36 },
    });

    handle.update({ label: "Close sidebar", symbol: "sidebar.left", order: 0 });
    store.flush();
    expect(published).toHaveLength(2);
    expect(published[1]?.revision).toBeGreaterThan(published[0]?.revision ?? 0);
  });

  it("sends positional ids for menu entries and runs the picked entry", () => {
    const store = createStore();
    const pin = vi.fn();
    const relax = vi.fn();
    const handle = store.register("thread-menu", {
      label: "Thread actions",
      symbol: "ellipsis",
      order: 10,
      menu: [
        [{ label: "Pin", symbol: "pin", onPick: pin }],
        [
          {
            label: "Mood",
            onPick: () => undefined,
            children: [{ label: "Relax · 2", onPick: relax }],
          },
        ],
      ],
    });
    handle.setElement(placeButton({ x: 302, y: 68, size: 36 }));
    store.flush();
    const snapshot = published.at(-1);
    const menu = snapshot?.items[0]?.menu;
    expect(
      menu?.map((section) => section.entries.map((entry) => entry.id)),
    ).toEqual([["thread-menu/s0e0"], ["thread-menu/s1e0"]]);
    expect(menu?.[1]?.entries[0]?.children?.[0]?.id).toBe("thread-menu/s1e0c0");

    deliver({
      type: "chrome-activate",
      revision: snapshot?.revision ?? 0,
      itemId: "thread-menu",
      entryId: "thread-menu/s1e0c0",
    });
    expect(relax).toHaveBeenCalledOnce();
    expect(pin).not.toHaveBeenCalled();
  });

  it("forwards a tap on a glass button to its web button", () => {
    const store = createStore();
    const handle = store.register("right-panel-toggle", {
      label: "Show right panel",
      symbol: "sidebar.right",
      order: 40,
    });
    const button = placeButton({ x: 350, y: 68, size: 36 });
    const click = vi.fn();
    button.addEventListener("click", click);
    handle.setElement(button);
    store.flush();
    deliver({
      type: "chrome-activate",
      revision: published.at(-1)?.revision ?? 0,
      itemId: "right-panel-toggle",
    });
    expect(click).toHaveBeenCalledOnce();
  });

  it("drops a pick from a revision the page no longer keeps", () => {
    const store = createStore();
    const pin = vi.fn();
    const handle = store.register("thread-menu", {
      label: "Thread actions",
      symbol: "ellipsis",
      order: 10,
      menu: [[{ label: "Pin", onPick: pin }]],
    });
    handle.setElement(placeButton({ x: 302, y: 68, size: 36 }));
    store.flush();
    deliver({
      type: "chrome-activate",
      revision: 999,
      itemId: "thread-menu",
      entryId: "thread-menu/s0e0",
    });
    expect(pin).not.toHaveBeenCalled();
  });

  it("clears the shell's chrome when the last slot leaves", () => {
    const store = createStore();
    const handle = store.register("sidebar-toggle", {
      label: "Toggle sidebar",
      symbol: "sidebar.left",
      order: 0,
    });
    handle.setElement(placeButton({ x: 12, y: 68, size: 36 }));
    store.flush();
    handle.dispose();
    expect(published.at(-1)?.items).toEqual([]);
  });
});
