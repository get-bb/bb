// @vitest-environment jsdom

import {
  chromeSnapshotSchema,
  type ChromeSnapshot,
  type ShellToPageEvent,
} from "@bb/mobile-bridge";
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
  let frames: FrameRequestCallback[];

  beforeEach(() => {
    published = [];
    deliver = () => undefined;
    frames = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    const root = document.createElement("div");
    root.id = "root";
    document.body.append(root);
    document.elementFromPoint = (x: number, y: number) =>
      [...document.querySelectorAll("[data-cover], button")].find((node) => {
        const rect = node.getBoundingClientRect();
        return (
          x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
        );
      }) ?? null;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  function runFrames() {
    const pending = frames;
    frames = [];
    for (const callback of pending) callback(0);
  }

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

  function pick(revision: number, itemId: string, entryId?: string) {
    deliver({
      type: "chrome-activate",
      revision,
      itemId,
      ...(entryId === undefined ? {} : { entryId }),
    });
  }

  const sidebar = {
    label: "Toggle sidebar",
    symbol: "sidebar.left",
    order: 0,
    target: "app",
  };

  function threadMenu(
    target: string,
    menu: NonNullable<
      Parameters<ReturnType<typeof createStore>["register"]>[1]["menu"]
    >,
  ) {
    return {
      label: "Thread actions",
      symbol: "ellipsis",
      order: 10,
      target,
      menu,
    };
  }

  it("publishes a snapshot only when what the shell draws changes", () => {
    const store = createStore();
    const handle = store.register("sidebar-toggle", sidebar);
    handle.setElement(placeButton({ x: 12, y: 68, size: 36 }));
    store.flush();
    store.flush();
    expect(published).toHaveLength(1);
    expect(published[0]?.items[0]).toMatchObject({
      id: "sidebar-toggle",
      hidden: false,
      frame: { x: 12, y: 68, width: 36, height: 36 },
    });

    handle.update({ ...sidebar, label: "Close sidebar" });
    store.flush();
    expect(published).toHaveLength(2);
    expect(published[1]?.revision).toBeGreaterThan(published[0]?.revision ?? 0);
  });

  it("names menu entries by action and choice identity and runs the picked one", () => {
    const store = createStore();
    const pin = vi.fn();
    const relax = vi.fn();
    const handle = store.register(
      "thread-menu",
      threadMenu("thread:A", [
        [{ key: "bb--core/pin", label: "Pin", symbol: "pin", onPick: pin }],
        [
          {
            key: "demo/mood",
            label: "Mood",
            onPick: () => undefined,
            children: [{ key: "relax two", label: "Relax", onPick: relax }],
          },
        ],
      ]),
    );
    handle.setElement(placeButton({ x: 302, y: 68, size: 36 }));
    store.flush();
    const snapshot = published.at(-1);
    const menu = snapshot?.items[0]?.menu;
    expect(menu?.map((section) => section.entries.map((e) => e.id))).toEqual([
      ["bb--core%2Fpin"],
      ["demo%2Fmood"],
    ]);
    expect(menu?.[1]?.entries[0]?.children?.[0]?.id).toBe(
      "demo%2Fmood/relax%20two",
    );

    pick(snapshot?.revision ?? 0, "thread-menu", "demo%2Fmood/relax%20two");
    expect(relax).toHaveBeenCalledOnce();
    expect(pin).not.toHaveBeenCalled();
  });

  it("discards a pick whose target changed, even when the menu looks the same", () => {
    const store = createStore();
    const pinA = vi.fn();
    const pinB = vi.fn();
    const handle = store.register(
      "thread-menu",
      threadMenu("thread:A", [
        [{ key: "core/pin", label: "Pin", onPick: pinA }],
      ]),
    );
    handle.setElement(placeButton({ x: 302, y: 68, size: 36 }));
    store.flush();
    const shownForA = published.at(-1)?.revision ?? 0;

    handle.update(
      threadMenu("thread:B", [
        [{ key: "core/pin", label: "Pin", onPick: pinB }],
      ]),
    );
    store.flush();
    expect(published.at(-1)?.revision).toBeGreaterThan(shownForA);

    pick(shownForA, "thread-menu", "core%2Fpin");
    expect(pinA).not.toHaveBeenCalled();
    expect(pinB).not.toHaveBeenCalled();
  });

  it("follows a choice by id when refreshed data reorders the choices", () => {
    const store = createStore();
    const moved: string[] = [];
    const menuFor = (ids: string[]) =>
      threadMenu("thread:A", [
        [
          {
            key: "core/move",
            label: "Move to section",
            onPick: () => undefined,
            children: ids.map((id) => ({
              key: id,
              label: id,
              onPick: () => moved.push(id),
            })),
          },
        ],
      ]);
    const handle = store.register("thread-menu", menuFor(["planning", "done"]));
    handle.setElement(placeButton({ x: 302, y: 68, size: 36 }));
    store.flush();
    const shown = published.at(-1)?.revision ?? 0;
    handle.update(menuFor(["done", "planning"]));
    store.flush();

    pick(shown, "thread-menu", "core%2Fmove/planning");
    expect(moved).toEqual(["planning"]);

    handle.update(menuFor(["done"]));
    store.flush();
    pick(shown, "thread-menu", "core%2Fmove/planning");
    expect(moved).toEqual(["planning"]);
  });

  it("forwards a tap on a glass button to its web button", () => {
    const store = createStore();
    const handle = store.register("right-panel-toggle", {
      label: "Show right panel",
      symbol: "sidebar.right",
      order: 40,
      target: "thread:A",
    });
    const button = placeButton({ x: 350, y: 68, size: 36 });
    const click = vi.fn();
    button.addEventListener("click", click);
    handle.setElement(button);
    store.flush();
    pick(published.at(-1)?.revision ?? 0, "right-panel-toggle");
    expect(click).toHaveBeenCalledOnce();
  });

  it("keeps the eight newest revisions and drops picks from older ones", () => {
    const store = createStore();
    const pin = vi.fn();
    const handle = store.register(
      "thread-menu",
      threadMenu("thread:A", [
        [{ key: "core/pin", label: "Pin", onPick: pin }],
      ]),
    );
    handle.setElement(placeButton({ x: 302, y: 68, size: 36 }));
    for (let index = 0; index < 9; index += 1) {
      handle.update({
        ...threadMenu("thread:A", [
          [{ key: "core/pin", label: "Pin", onPick: pin }],
        ]),
        label: `Thread actions ${String(index)}`,
      });
      store.flush();
    }
    const revisions = published.map((snapshot) => snapshot.revision);
    expect(revisions).toHaveLength(9);

    pick(revisions[0] ?? 0, "thread-menu", "core%2Fpin");
    expect(pin).not.toHaveBeenCalled();
    pick(revisions[1] ?? 0, "thread-menu", "core%2Fpin");
    expect(pin).toHaveBeenCalledOnce();
  });

  it("keeps a menu that exceeds the wire limits on the web and still publishes the toolbar", () => {
    const store = createStore();
    const destinations = Array.from({ length: 65 }, (_, index) => ({
      key: `sec_${String(index)}`,
      label: `Section ${String(index)}`,
      onPick: () => undefined,
    }));
    const sidebarHandle = store.register("sidebar-toggle", sidebar);
    sidebarHandle.setElement(placeButton({ x: 12, y: 68, size: 36 }));
    const handle = store.register(
      "thread-menu",
      threadMenu("thread:A", [
        [
          {
            key: "core/move",
            label: "Move to section",
            onPick: () => undefined,
            children: destinations,
          },
        ],
      ]),
    );
    const trigger = placeButton({ x: 302, y: 68, size: 36 });
    const click = vi.fn();
    trigger.addEventListener("click", click);
    handle.setElement(trigger);
    store.flush();

    const snapshot = published.at(-1);
    expect(snapshot?.items.map((item) => item.id)).toEqual([
      "sidebar-toggle",
      "thread-menu",
    ]);
    expect(snapshot?.items[1]?.menu).toBeUndefined();
    pick(snapshot?.revision ?? 0, "thread-menu");
    expect(click).toHaveBeenCalledOnce();
  });

  it("publishes the first sixteen slots by order when more are registered", () => {
    const store = createStore();
    for (let index = 0; index < 18; index += 1) {
      const handle = store.register(`slot-${String(index)}`, {
        ...sidebar,
        label: `Slot ${String(index)}`,
        order: 17 - index,
      });
      handle.setElement(placeButton({ x: 4 + index * 20, y: 68, size: 18 }));
    }
    store.flush();

    const snapshot = published.at(-1);
    expect(chromeSnapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(snapshot?.items).toHaveLength(16);
    expect(snapshot?.items[0]?.id).toBe("slot-17");
    expect(snapshot?.items.map((item) => item.id)).not.toContain("slot-0");
  });

  it("drops the largest menus first when the snapshot as a whole is too big", () => {
    const store = createStore();
    const rows = (count: number, prefix: string) =>
      Array.from({ length: count }, (_, index) => ({
        key: `${prefix}${String(index)}`,
        label: `Row ${String(index)}`,
        onPick: () => undefined,
      }));
    const big = store.register("thread-menu", {
      ...threadMenu("thread:A", [rows(64, "a"), rows(64, "b")]),
    });
    big.setElement(placeButton({ x: 250, y: 68, size: 36 }));
    const second = store.register("other-menu", {
      ...threadMenu("thread:A", [rows(64, "c"), rows(63, "d")]),
      order: 20,
    });
    second.setElement(placeButton({ x: 300, y: 68, size: 36 }));
    const small = store.register("small-menu", {
      ...threadMenu("thread:A", [rows(2, "e")]),
      order: 30,
    });
    small.setElement(placeButton({ x: 340, y: 68, size: 36 }));
    store.flush();

    const items = published.at(-1)?.items ?? [];
    expect(items.map((item) => item.menu !== undefined)).toEqual([
      false,
      true,
      true,
    ]);
  });

  it("hides a glass button under a static portal and shows it again when the portal leaves", async () => {
    const store = createStore();
    const handle = store.register("sidebar-toggle", sidebar);
    handle.setElement(placeButton({ x: 12, y: 68, size: 36 }));
    store.flush();
    expect(published.at(-1)?.items[0]?.hidden).toBe(false);

    const cover = document.createElement("div");
    cover.setAttribute("data-cover", "");
    cover.getBoundingClientRect = () =>
      DOMRect.fromRect({ x: 0, y: 0, width: 390, height: 844 });
    document.body.prepend(cover);
    await Promise.resolve();
    runFrames();
    expect(published.at(-1)?.items[0]?.hidden).toBe(true);

    cover.remove();
    await Promise.resolve();
    runFrames();
    expect(published.at(-1)?.items[0]?.hidden).toBe(false);
  });

  it("settles over several frames only for motion that can cover or move the controls", () => {
    const store = createStore();
    const handle = store.register("sidebar-toggle", sidebar);
    const header = document.createElement("header");
    document.getElementById("root")?.append(header);
    const button = placeButton({ x: 12, y: 68, size: 36 });
    header.append(button);
    handle.setElement(button);
    store.flush();
    runFrames();

    const spinner = document.createElement("span");
    document.getElementById("root")?.append(spinner);
    spinner.dispatchEvent(new Event("animationstart", { bubbles: true }));
    expect(frames).toHaveLength(0);

    header.dispatchEvent(new Event("transitionrun", { bubbles: true }));
    expect(frames).toHaveLength(1);
    runFrames();
    expect(frames).toHaveLength(0);

    const drawer = document.createElement("div");
    const fade = document.createElement("div");
    document.body.append(drawer, fade);
    drawer.dispatchEvent(new Event("transitionrun", { bubbles: true }));
    fade.dispatchEvent(new Event("animationstart", { bubbles: true }));
    runFrames();
    expect(frames).toHaveLength(1);
    fade.dispatchEvent(new Event("animationend", { bubbles: true }));
    runFrames();
    expect(frames).toHaveLength(1);
    drawer.dispatchEvent(new Event("transitionend", { bubbles: true }));
    runFrames();
    expect(frames).toHaveLength(0);
  });

  it("clears the shell's chrome when the last slot leaves", () => {
    const store = createStore();
    const handle = store.register("sidebar-toggle", sidebar);
    handle.setElement(placeButton({ x: 12, y: 68, size: 36 }));
    store.flush();
    handle.dispose();
    expect(published.at(-1)?.items).toEqual([]);
  });
});

describe("chrome item wire ids", () => {
  it("encodes plugin keys the wire alphabet does not allow and stays activatable", () => {
    const published: ChromeSnapshot[] = [];
    let deliver: (event: ShellToPageEvent) => void = () => undefined;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    const store = createNativeChromeStore({
      publish: (snapshot) => published.push(snapshot),
      subscribe: (listener) => {
        deliver = listener;
        return () => undefined;
      },
    });
    const ids = [
      "header-action:my plugin/star ★",
      `header-action:${"long-plugin-id/".repeat(12)}`,
    ];
    const clicks: string[] = [];
    for (const [index, id] of ids.entries()) {
      const handle = store.register(id, {
        label: "Star",
        symbol: "star",
        order: index,
        target: "thread:A",
      });
      const button = placeButton({ x: 200 + index * 50, y: 68, size: 36 });
      document.elementFromPoint = () => null;
      button.addEventListener("click", () => clicks.push(id));
      handle.setElement(button);
    }
    document.elementFromPoint = (x: number, y: number) =>
      [...document.querySelectorAll("button")].find((node) => {
        const rect = node.getBoundingClientRect();
        return (
          x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
        );
      }) ?? null;
    store.flush();
    const snapshot = published.at(-1);
    expect(chromeSnapshotSchema.safeParse(snapshot).success).toBe(true);
    for (const item of snapshot?.items ?? []) {
      deliver({
        type: "chrome-activate",
        revision: snapshot?.revision ?? 0,
        itemId: item.id,
      });
    }
    expect(clicks).toEqual(ids);
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });
});
