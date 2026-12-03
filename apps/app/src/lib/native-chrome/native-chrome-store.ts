import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import type {
  ChromeFrame,
  ChromeItem,
  ChromeMenuEntry,
  ChromeMenuSection,
  ChromeSnapshot,
  ShellToPageEvent,
} from "@bb/mobile-bridge";

export interface NativeChromeMenuLeaf {
  label: string;
  symbol?: string;
  destructive?: boolean;
  disabled?: boolean;
  selected?: boolean;
  onPick(): void;
}

export interface NativeChromeMenuEntry extends NativeChromeMenuLeaf {
  children?: readonly NativeChromeMenuLeaf[];
}

export interface NativeChromeSlotSpec {
  label: string;
  symbol: string;
  order: number;
  disabled?: boolean;
  menu?: readonly (readonly NativeChromeMenuEntry[])[];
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

const LABEL_MAX = 200;
const KEPT_REVISIONS = 8;
const TRANSITION_SETTLE_MS = 700;

function clampLabel(label: string): string {
  const trimmed = label.trim();
  if (trimmed.length === 0) return "Untitled";
  return trimmed.length > LABEL_MAX ? trimmed.slice(0, LABEL_MAX) : trimmed;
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
    width: Math.round(rect.width * 2) / 2,
    height: Math.round(rect.height * 2) / 2,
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

export interface NativeChromeStore {
  register(id: string, spec: NativeChromeSlotSpec): NativeChromeSlotHandle;
  flush(): void;
}

export function createNativeChromeStore(
  environment: NativeChromeEnvironment,
): NativeChromeStore {
  const slots = new Map<string, SlotRecord>();
  const handlersByRevision = new Map<number, Map<string, () => void>>();
  let revision = 0;
  let lastPayload: string | null = null;
  let frameRequest: number | null = null;
  let settleUntil = 0;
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

  const buildMenu = (
    itemId: string,
    sections: readonly (readonly NativeChromeMenuEntry[])[],
    handlers: Map<string, () => void>,
  ): ChromeMenuSection[] =>
    sections
      .filter((section) => section.length > 0)
      .map((section, sectionIndex) => ({
        entries: section.map((entry, entryIndex): ChromeMenuEntry => {
          const id = `${itemId}/s${String(sectionIndex)}e${String(entryIndex)}`;
          handlers.set(id, entry.onPick);
          const children = entry.children?.map((child, childIndex) => {
            const childId = `${id}c${String(childIndex)}`;
            handlers.set(childId, child.onPick);
            return {
              id: childId,
              label: clampLabel(child.label),
              ...(child.symbol === undefined ? {} : { symbol: child.symbol }),
              ...(child.destructive ? { destructive: true } : {}),
              ...(child.disabled ? { disabled: true } : {}),
              ...(child.selected ? { selected: true } : {}),
            };
          });
          return {
            id,
            label: clampLabel(entry.label),
            ...(entry.symbol === undefined ? {} : { symbol: entry.symbol }),
            ...(entry.destructive ? { destructive: true } : {}),
            ...(entry.disabled ? { disabled: true } : {}),
            ...(entry.selected ? { selected: true } : {}),
            ...(children === undefined ? {} : { children }),
          };
        }),
      }));

  const publishNow = () => {
    frameRequest = null;
    const view = readView();
    const hitTest = (x: number, y: number) => document.elementFromPoint(x, y);
    const handlers = new Map<string, () => void>();
    const items: ChromeItem[] = [...slots.values()]
      .sort((left, right) => left.spec.order - right.spec.order)
      .map((slot) => {
        const { frame, hidden } = measureChromeSlot(
          slot.element,
          view,
          hitTest,
        );
        const element = slot.element;
        handlers.set(slot.id, () => element?.click());
        return {
          id: slot.id,
          label: clampLabel(slot.spec.label),
          symbol: slot.spec.symbol,
          frame,
          hidden: hidden || document.visibilityState === "hidden",
          ...(slot.spec.disabled ? { disabled: true } : {}),
          ...(slot.spec.menu === undefined
            ? {}
            : { menu: buildMenu(slot.id, slot.spec.menu, handlers) }),
        };
      });
    const colorScheme = document.documentElement.classList.contains("dark")
      ? "dark"
      : "light";
    const payload = JSON.stringify({ colorScheme, items });
    if (payload !== lastPayload) {
      lastPayload = payload;
      revision += 1;
      environment.publish({ revision, colorScheme, items });
    }
    handlersByRevision.set(revision, handlers);
    for (const kept of handlersByRevision.keys()) {
      if (kept <= revision - KEPT_REVISIONS) handlersByRevision.delete(kept);
    }
    if (performance.now() < settleUntil) schedule();
  };

  const schedule = () => {
    if (frameRequest !== null) return;
    frameRequest = window.requestAnimationFrame(publishNow);
  };

  const settle = () => {
    settleUntil = performance.now() + TRANSITION_SETTLE_MS;
    schedule();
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
    const mutations = new MutationObserver(settle);
    mutations.observe(document.body, { childList: true });
    mutations.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    mutations.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ["data-state", "inert", "hidden", "data-mobile-open"],
    });
    const viewport = window.visualViewport;
    window.addEventListener("resize", schedule);
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    document.addEventListener("transitionrun", settle, true);
    document.addEventListener("animationstart", settle, true);
    document.addEventListener("visibilitychange", schedule);
    const unsubscribe = environment.subscribe((event) => {
      if (event.type === "resume" || event.type === "safe-area") {
        lastPayload = null;
        schedule();
        return;
      }
      if (event.type !== "chrome-activate") return;
      const handlers = handlersByRevision.get(event.revision);
      const key = event.entryId === undefined ? event.itemId : event.entryId;
      handlers?.get(key)?.();
    });
    stopObserving = () => {
      for (const release of resizeRegistrations.values()) release();
      resizeRegistrations.clear();
      mutations.disconnect();
      window.removeEventListener("resize", schedule);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
      document.removeEventListener("transitionrun", settle, true);
      document.removeEventListener("animationstart", settle, true);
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
          if (slots.size === 0) {
            stopObserving?.();
            stopObserving = null;
            if (frameRequest !== null) {
              window.cancelAnimationFrame(frameRequest);
              frameRequest = null;
            }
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
