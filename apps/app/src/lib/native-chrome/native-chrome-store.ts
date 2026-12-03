import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import {
  CHROME_ITEM_LIMIT,
  CHROME_SNAPSHOT_NODE_LIMIT,
  chromeItemSchema,
  chromeSnapshotSchema,
  countChromeMenuNodes,
  type ChromeFrame,
  type ChromeItem,
  type ChromeMenuEntry,
  type ChromeMenuSection,
  type ChromeSnapshot,
  type ShellToPageEvent,
} from "@bb/mobile-bridge";

export interface NativeChromeMenuLeaf {
  key: string;
  label: string;
  accessibilityLabel?: string;
  symbol?: string;
  destructive?: boolean;
  disabled?: boolean;
  selected?: boolean;
  onPick(): void;
}

export interface NativeChromeMenuEntry extends NativeChromeMenuLeaf {
  detail?: string;
  heading?: string;
  hint?: string;
  children?: readonly NativeChromeMenuLeaf[];
}

export type NativeChromeMenu = readonly (readonly NativeChromeMenuEntry[])[];

export interface NativeChromeSlotSpec {
  label: string;
  symbol: string;
  order: number;
  target: string;
  disabled?: boolean;
  menu?: NativeChromeMenu;
}

export interface NativeChromeEnvironment {
  publish(snapshot: ChromeSnapshot): void;
  subscribe(listener: (event: ShellToPageEvent) => void): () => void;
}

export interface NativeChromeSlotHandle {
  update(spec: NativeChromeSlotSpec): void;
  setElement(element: HTMLElement | null): void;
  dispose(): void;
}

interface SlotRecord {
  id: string;
  element: HTMLElement | null;
  spec: NativeChromeSlotSpec;
}

interface BuiltMenu {
  sections: ChromeMenuSection[];
  json: string;
  fits: boolean;
}

const LABEL_MAX = 200;
const KEPT_REVISIONS = 8;
const COVER_SETTLE_MS = 700;
const FALLBACK_SYMBOL = "circle";
const WIRE_SAFE = /^[A-Za-z0-9_.-]$/u;
const FRAME_MAX = 1024;

function clampLabel(label: string): string {
  const trimmed = label.trim();
  if (trimmed.length === 0) return "Untitled";
  return trimmed.length > LABEL_MAX ? trimmed.slice(0, LABEL_MAX) : trimmed;
}

export function encodeChromeKey(key: string): string {
  let encoded = "";
  for (const character of key) {
    if (WIRE_SAFE.test(character)) {
      encoded += character;
      continue;
    }
    for (const byte of new TextEncoder().encode(character)) {
      encoded += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    }
  }
  return encoded;
}

const WIRE_ID_MAX = 128;

function hashKey(key: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(key)) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function chromeItemWireId(slotId: string): string {
  const encoded = encodeChromeKey(slotId);
  return encoded.length <= WIRE_ID_MAX ? encoded : `slot-${hashKey(slotId)}`;
}

function menuEntryId(entry: NativeChromeMenuLeaf): string {
  return encodeChromeKey(entry.key);
}

function menuChildId(
  entry: NativeChromeMenuLeaf,
  child: NativeChromeMenuLeaf,
): string {
  return `${encodeChromeKey(entry.key)}/${encodeChromeKey(child.key)}`;
}

function wireLeaf(id: string, leaf: NativeChromeMenuLeaf): ChromeMenuEntry {
  return {
    id,
    label: clampLabel(leaf.label),
    ...(leaf.accessibilityLabel === undefined
      ? {}
      : { accessibilityLabel: leaf.accessibilityLabel }),
    ...(leaf.symbol === undefined ? {} : { symbol: leaf.symbol }),
    ...(leaf.destructive ? { destructive: true } : {}),
    ...(leaf.disabled ? { disabled: true } : {}),
    ...(leaf.selected ? { selected: true } : {}),
  };
}

function buildMenu(menu: NativeChromeMenu): BuiltMenu {
  const sections = menu
    .filter((section) => section.length > 0)
    .map((section) => ({
      entries: section.map((entry): ChromeMenuEntry => ({
        ...wireLeaf(menuEntryId(entry), entry),
        ...(entry.detail === undefined ? {} : { detail: entry.detail }),
        ...(entry.heading === undefined ? {} : { heading: entry.heading }),
        ...(entry.hint === undefined ? {} : { hint: entry.hint }),
        ...(entry.children === undefined
          ? {}
          : {
              children: entry.children.map((child) =>
                wireLeaf(menuChildId(entry, child), child),
              ),
            }),
      })),
    }));
  return {
    sections,
    json: JSON.stringify(sections),
    fits: menuFitsItem(sections),
  };
}

function resolvePick(
  menu: NativeChromeMenu | undefined,
  entryId: string,
): NativeChromeMenuLeaf | null {
  for (const section of menu ?? []) {
    for (const entry of section) {
      if (menuEntryId(entry) === entryId) {
        return entry.children === undefined ? entry : null;
      }
      for (const child of entry.children ?? []) {
        if (menuChildId(entry, child) === entryId) {
          return entry.disabled === true ? null : child;
        }
      }
    }
  }
  return null;
}

export function measureChromeSlot(
  element: HTMLElement | null,
  view: {
    width: number;
    height: number;
    offsetLeft: number;
    offsetTop: number;
  },
  hitTest: (x: number, y: number) => Element | null,
): { frame: ChromeFrame; hidden: boolean } {
  const empty = { frame: { x: 0, y: 0, width: 0, height: 0 }, hidden: true };
  if (element === null || !element.isConnected) return empty;
  const rect = element.getBoundingClientRect();
  const frame = {
    x: Math.round((rect.left - view.offsetLeft) * 2) / 2,
    y: Math.round((rect.top - view.offsetTop) * 2) / 2,
    width: Math.min(FRAME_MAX, Math.round(rect.width * 2) / 2),
    height: Math.min(FRAME_MAX, Math.round(rect.height * 2) / 2),
  };
  if (frame.width <= 0 || frame.height <= 0) return { frame, hidden: true };
  if (
    frame.x + frame.width <= 0 ||
    frame.y + frame.height <= 0 ||
    frame.x >= view.width ||
    frame.y >= view.height
  ) {
    return { frame, hidden: true };
  }
  if (element.closest("[inert]") !== null) return { frame, hidden: true };
  const hit = hitTest(rect.left + rect.width / 2, rect.top + rect.height / 2);
  return { frame, hidden: hit === null || !element.contains(hit) };
}

function menuFitsItem(sections: ChromeMenuSection[]): boolean {
  return chromeItemSchema.safeParse({
    id: "menu",
    label: "Menu",
    symbol: FALLBACK_SYMBOL,
    frame: { x: 0, y: 0, width: 0, height: 0 },
    hidden: true,
    menu: sections,
  }).success;
}

function withinSnapshotLimit(items: readonly ChromeItem[]): ChromeItem[] {
  const result = [...items];
  let total = result.reduce(
    (sum, item) => sum + countChromeMenuNodes(item.menu),
    0,
  );
  const largestFirst = result
    .map((item, index) => ({ index, size: countChromeMenuNodes(item.menu) }))
    .filter(({ size }) => size > 0)
    .sort((left, right) => right.size - left.size);
  for (const { index, size } of largestFirst) {
    if (total <= CHROME_SNAPSHOT_NODE_LIMIT) break;
    const item = result[index];
    if (item !== undefined) result[index] = withoutMenu(item);
    total -= size;
  }
  return result;
}

function withoutMenu(item: ChromeItem): ChromeItem {
  const { menu: _menu, ...rest } = item;
  return rest;
}

export interface NativeChromeStore {
  register(id: string, spec: NativeChromeSlotSpec): NativeChromeSlotHandle;
  flush(): void;
}

export function createNativeChromeStore(
  environment: NativeChromeEnvironment,
): NativeChromeStore {
  const slots = new Map<string, SlotRecord>();
  const targetsByRevision = new Map<number, Map<string, string>>();
  const builtMenus = new WeakMap<NativeChromeMenu, BuiltMenu>();
  let revision = 0;
  let lastPayload: string | null = null;
  let frameRequest: number | null = null;
  let settleUntil = 0;
  const coverMotions = new Map<Element, number>();
  let stopObserving: (() => void) | null = null;
  const resizeRegistrations = new Map<Element, () => void>();

  const readView = () => {
    const viewport = window.visualViewport;
    return {
      width: viewport?.width ?? window.innerWidth,
      height: viewport?.height ?? window.innerHeight,
      offsetLeft: viewport?.offsetLeft ?? 0,
      offsetTop: viewport?.offsetTop ?? 0,
    };
  };

  const menuFor = (menu: NativeChromeMenu): BuiltMenu => {
    const cached = builtMenus.get(menu);
    if (cached !== undefined) return cached;
    const built = buildMenu(menu);
    builtMenus.set(menu, built);
    return built;
  };

  const publishNow = () => {
    frameRequest = null;
    const view = readView();
    const hitTest = (x: number, y: number) => document.elementFromPoint(x, y);
    const documentHidden = document.visibilityState === "hidden";
    const ordered = [...slots.values()]
      .sort((left, right) => left.spec.order - right.spec.order)
      .slice(0, CHROME_ITEM_LIMIT);
    const items = withinSnapshotLimit(
      ordered.map((slot): ChromeItem => {
        const { frame, hidden } = measureChromeSlot(
          slot.element,
          view,
          hitTest,
        );
        const symbol = /^[a-z0-9.]{1,96}$/u.test(slot.spec.symbol)
          ? slot.spec.symbol
          : FALLBACK_SYMBOL;
        const menu =
          slot.spec.menu === undefined ? undefined : menuFor(slot.spec.menu);
        return {
          id: chromeItemWireId(slot.id),
          label: clampLabel(slot.spec.label),
          symbol,
          frame,
          hidden: hidden || documentHidden,
          ...(slot.spec.disabled ? { disabled: true } : {}),
          ...(menu?.fits ? { menu: menu.sections } : {}),
        };
      }),
    );
    const colorScheme = document.documentElement.classList.contains("dark")
      ? "dark"
      : "light";
    const payload = JSON.stringify({
      colorScheme,
      targets: ordered.map((slot) => slot.spec.target),
      items: items.map((item) => ({ ...item, menu: item.menu !== undefined })),
      menus: items.map((item, index) => {
        const menu = ordered[index]?.spec.menu;
        return item.menu === undefined || menu === undefined
          ? null
          : menuFor(menu).json;
      }),
    });
    const snapshot: ChromeSnapshot = {
      revision: revision + 1,
      colorScheme,
      items,
    };
    if (
      payload !== lastPayload &&
      !chromeSnapshotSchema.safeParse(snapshot).success
    ) {
      console.error("native chrome: snapshot failed the bridge schema");
      lastPayload = payload;
    }
    if (payload !== lastPayload) {
      lastPayload = payload;
      revision += 1;
      targetsByRevision.set(
        revision,
        new Map(
          ordered.map((slot) => [chromeItemWireId(slot.id), slot.spec.target]),
        ),
      );
      for (const kept of targetsByRevision.keys()) {
        if (kept <= revision - KEPT_REVISIONS) targetsByRevision.delete(kept);
      }
      environment.publish(snapshot);
    }
    if (performance.now() < settleUntil) schedule();
  };

  const schedule = () => {
    if (frameRequest !== null) return;
    frameRequest = window.requestAnimationFrame(publishNow);
  };

  const activate = (
    event: Extract<ShellToPageEvent, { type: "chrome-activate" }>,
  ) => {
    const target = targetsByRevision.get(event.revision)?.get(event.itemId);
    const slot = [...slots.values()].find(
      (candidate) => chromeItemWireId(candidate.id) === event.itemId,
    );
    if (target === undefined || slot === undefined) return;
    if (slot.spec.target !== target || slot.spec.disabled === true) return;
    if (event.entryId === undefined) {
      slot.element?.click();
      return;
    }
    const pick = resolvePick(slot.spec.menu, event.entryId);
    if (pick === null || pick.disabled === true) return;
    pick.onPick();
  };

  const movesControls = (element: Element) => {
    for (const slot of slots.values()) {
      if (slot.element !== null && element.contains(slot.element)) return true;
    }
    return false;
  };

  const mayCoverControls = (element: Element) => {
    const root = document.getElementById("root");
    if (root !== null && !root.contains(element)) return true;
    const layer = element.closest("[data-state]");
    if (layer === null) return false;
    const position = window.getComputedStyle(layer).position;
    return position === "fixed" || position === "absolute";
  };

  const onMotionStart = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (movesControls(target)) {
      schedule();
      return;
    }
    if (!mayCoverControls(target)) return;
    coverMotions.set(target, (coverMotions.get(target) ?? 0) + 1);
    settleUntil = performance.now() + COVER_SETTLE_MS;
    schedule();
  };

  const onMotionEnd = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const running = coverMotions.get(target);
    if (running !== undefined) {
      if (running > 1) coverMotions.set(target, running - 1);
      else coverMotions.delete(target);
      if (coverMotions.size === 0) settleUntil = 0;
      schedule();
      return;
    }
    if (movesControls(target)) schedule();
  };

  const observeResize = (element: Element) => {
    if (resizeRegistrations.has(element)) return;
    resizeRegistrations.set(
      element,
      observeSharedResize(element, { read: () => undefined, write: schedule }),
    );
  };

  const unobserveResize = (element: Element) => {
    resizeRegistrations.get(element)?.();
    resizeRegistrations.delete(element);
  };

  const startObserving = () => {
    observeResize(document.documentElement);
    for (const slot of slots.values()) {
      if (slot.element !== null) observeResize(slot.element);
    }
    const layers = new MutationObserver(schedule);
    layers.observe(document.body, { childList: true });
    layers.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    const states = new MutationObserver(schedule);
    states.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ["data-state", "inert", "hidden"],
    });
    const viewport = window.visualViewport;
    window.addEventListener("resize", schedule);
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    document.addEventListener("transitionrun", onMotionStart, true);
    document.addEventListener("animationstart", onMotionStart, true);
    document.addEventListener("transitionend", onMotionEnd, true);
    document.addEventListener("transitioncancel", onMotionEnd, true);
    document.addEventListener("animationend", onMotionEnd, true);
    document.addEventListener("animationcancel", onMotionEnd, true);
    document.addEventListener("visibilitychange", schedule);
    const unsubscribe = environment.subscribe((event) => {
      if (event.type === "resume" || event.type === "safe-area") {
        lastPayload = null;
        schedule();
        return;
      }
      if (event.type === "chrome-activate") activate(event);
    });
    stopObserving = () => {
      for (const release of resizeRegistrations.values()) release();
      resizeRegistrations.clear();
      layers.disconnect();
      states.disconnect();
      window.removeEventListener("resize", schedule);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
      document.removeEventListener("transitionrun", onMotionStart, true);
      document.removeEventListener("animationstart", onMotionStart, true);
      document.removeEventListener("transitionend", onMotionEnd, true);
      document.removeEventListener("transitioncancel", onMotionEnd, true);
      document.removeEventListener("animationend", onMotionEnd, true);
      document.removeEventListener("animationcancel", onMotionEnd, true);
      document.removeEventListener("visibilitychange", schedule);
      unsubscribe();
    };
  };

  return {
    register(id, spec) {
      const record: SlotRecord = { id, element: null, spec };
      slots.set(id, record);
      if (stopObserving === null) startObserving();
      schedule();
      return {
        update(next) {
          record.spec = next;
          schedule();
        },
        setElement(element) {
          if (record.element === element) return;
          if (record.element !== null) unobserveResize(record.element);
          record.element = element;
          if (element !== null && stopObserving !== null) {
            observeResize(element);
          }
          schedule();
        },
        dispose() {
          if (slots.get(id) !== record) return;
          slots.delete(id);
          if (record.element !== null) unobserveResize(record.element);
          if (slots.size === 0) {
            stopObserving?.();
            stopObserving = null;
            if (frameRequest !== null) {
              window.cancelAnimationFrame(frameRequest);
              frameRequest = null;
            }
            settleUntil = 0;
            coverMotions.clear();
            publishNow();
            return;
          }
          schedule();
        },
      };
    },
    flush: publishNow,
  };
}
