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

export type NativeMenuTextRole = "row" | "subtitle";

export type NativeMenuTextMeasure = (
  text: string,
  role: NativeMenuTextRole,
) => number;

export interface NativeChromeEnvironment {
  publish(snapshot: ChromeSnapshot): void;
  subscribe(listener: (event: ShellToPageEvent) => void): () => void;
  menuTextMeasure(): NativeMenuTextMeasure | null;
  watchMenuText(onChange: () => void): () => void;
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
  measure: NativeMenuTextMeasure | null;
}

const LABEL_MAX = 200;
const KEPT_REVISIONS = 8;
export const NATIVE_MENU_LINE_WIDTH: Record<NativeMenuTextRole, number> = {
  row: 143,
  subtitle: 158,
};
export const NATIVE_MENU_WIDTH_MARGIN = 4;
const LINE_BREAK = /[\n\r\v\f\u0085\u2028\u2029]/u;
const FALLBACK_SYMBOL = "circle";
const WIRE_SAFE = /^[A-Za-z0-9_.-]$/u;
const FRAME_MAX = 1024;

function fitsMenuLine(
  text: string | undefined,
  role: NativeMenuTextRole,
  measure: NativeMenuTextMeasure,
): boolean {
  if (text === undefined) return true;
  if (LINE_BREAK.test(text)) return false;
  const width = measure(text, role);
  return (
    Number.isFinite(width) &&
    width <= NATIVE_MENU_LINE_WIDTH[role] - NATIVE_MENU_WIDTH_MARGIN
  );
}

function menuRowsFitOneLine(
  sections: readonly ChromeMenuSection[],
  measure: NativeMenuTextMeasure | null,
): boolean {
  if (measure === null) return false;
  return sections.every((section) =>
    section.entries.every(
      (entry) =>
        fitsMenuLine(entry.label, "row", measure) &&
        fitsMenuLine(entry.detail, "subtitle", measure) &&
        fitsMenuLine(entry.heading, "subtitle", measure) &&
        (entry.children ?? []).every((child) =>
          fitsMenuLine(child.label, "row", measure),
        ),
    ),
  );
}

function wireSymbol(spec: NativeChromeSlotSpec): string {
  return /^[a-z0-9.]{1,96}$/u.test(spec.symbol) ? spec.symbol : FALLBACK_SYMBOL;
}

function menuOperation(
  sections: readonly ChromeMenuSection[] | undefined,
  entryId: string,
): string | null {
  for (const section of sections ?? []) {
    for (const entry of section.entries) {
      const parent = [
        entry.id,
        entry.label,
        entry.detail ?? null,
        entry.accessibilityLabel ?? null,
        entry.symbol ?? null,
        entry.destructive === true,
        entry.selected === true,
        entry.disabled === true,
      ];
      if (entry.id === entryId) {
        return JSON.stringify([...parent, entry.children !== undefined]);
      }
      for (const child of entry.children ?? []) {
        if (child.id === entryId) {
          return JSON.stringify([
            entry.id,
            entry.label,
            child.id,
            child.label,
            child.accessibilityLabel ?? null,
            child.symbol ?? null,
            child.destructive === true,
            child.selected === true,
            child.disabled === true,
          ]);
        }
      }
    }
  }
  return null;
}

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

function wireMenu(menu: NativeChromeMenu): ChromeMenuSection[] {
  return menu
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
}

function buildMenu(
  menu: NativeChromeMenu,
  measure: NativeMenuTextMeasure | null,
): BuiltMenu {
  const sections = wireMenu(menu);
  return {
    sections,
    json: JSON.stringify(sections),
    fits: menuFitsItem(sections) && menuRowsFitOneLine(sections, measure),
    measure,
  };
}

export function toChromeMenuWire(menu: NativeChromeMenu): ChromeMenuSection[] {
  return wireMenu(menu);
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

const NON_LAYER_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "LINK",
  "META",
  "TEMPLATE",
  "NOSCRIPT",
]);
const COVER_SCAN_DEPTH = 4;
const COVERED_ATTRIBUTE = "data-native-chrome-covered";
const MOTION_EVENTS = [
  "transitionrun",
  "animationstart",
  "transitionend",
  "transitioncancel",
  "animationend",
  "animationcancel",
] as const;
const LAYER_ATTRIBUTES = [
  "class",
  "style",
  "hidden",
  "inert",
  "aria-hidden",
  "data-state",
];

const CLOSED_LAYER = '[data-state="closed"], [aria-hidden="true"], [inert]';

function onScreen(rect: DOMRect): boolean {
  return (
    rect.right > 0 &&
    rect.bottom > 0 &&
    rect.left < window.innerWidth &&
    rect.top < window.innerHeight
  );
}

function showsContent(element: Element, depth: number): boolean {
  const style = window.getComputedStyle(element);
  if (style.display === "none") return false;
  if (style.display !== "contents") {
    if (style.visibility === "hidden" || style.opacity === "0") return false;
    const rect = element.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return onScreen(rect) || !element.matches(CLOSED_LAYER);
    }
  }
  if (element.children.length === 0) return false;
  if (depth >= COVER_SCAN_DEPTH) return true;
  return [...element.children].some((child) => showsContent(child, depth + 1));
}

function bodyPortals(): Element[] {
  const root = document.getElementById("root");
  return [...document.body.children].filter(
    (child) => child !== root && !NON_LAYER_TAGS.has(child.tagName),
  );
}

export interface NativeChromeStore {
  register(id: string, spec: NativeChromeSlotSpec): NativeChromeSlotHandle;
  observeLayerHost(element: Element): () => void;
  flush(): void;
}

interface PublishedItem {
  target: string;
  item: ChromeItem;
}

export function createNativeChromeStore(
  environment: NativeChromeEnvironment,
): NativeChromeStore {
  const slots = new Map<string, SlotRecord>();
  const publishedByRevision = new Map<number, Map<string, PublishedItem>>();
  const builtMenus = new WeakMap<NativeChromeMenu, BuiltMenu>();
  let revision = 0;
  let lastPayload: string | null = null;
  let frameRequest: number | null = null;
  const layerHosts = new Set<Element>();
  let hostObserver: MutationObserver | null = null;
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
    const measure = environment.menuTextMeasure();
    const cached = builtMenus.get(menu);
    if (cached !== undefined && cached.measure === measure) return cached;
    const built = buildMenu(menu, measure);
    builtMenus.set(menu, built);
    return built;
  };

  const publishNow = () => {
    frameRequest = null;
    const view = readView();
    const hitTest = (x: number, y: number) => document.elementFromPoint(x, y);
    const documentHidden = document.visibilityState === "hidden";
    const covered = coverPresent();
    if (document.documentElement.hasAttribute(COVERED_ATTRIBUTE) !== covered) {
      document.documentElement.toggleAttribute(COVERED_ATTRIBUTE, covered);
    }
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
        const symbol = wireSymbol(slot.spec);
        const menu =
          slot.spec.menu === undefined ? undefined : menuFor(slot.spec.menu);
        return {
          id: chromeItemWireId(slot.id),
          label: clampLabel(slot.spec.label),
          symbol,
          frame,
          hidden: hidden || documentHidden || covered,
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
      publishedByRevision.set(
        revision,
        new Map(
          items.map((item, index) => [
            item.id,
            { target: ordered[index]?.spec.target ?? "", item },
          ]),
        ),
      );
      for (const kept of publishedByRevision.keys()) {
        if (kept <= revision - KEPT_REVISIONS) {
          publishedByRevision.delete(kept);
        }
      }
      environment.publish(snapshot);
    }
    if (motionRunning()) schedule();
  };

  const schedule = () => {
    if (frameRequest !== null) return;
    frameRequest = window.requestAnimationFrame(publishNow);
  };

  const activate = (
    event: Extract<ShellToPageEvent, { type: "chrome-activate" }>,
  ) => {
    const published = publishedByRevision
      .get(event.revision)
      ?.get(event.itemId);
    const slot = [...slots.values()].find(
      (candidate) => chromeItemWireId(candidate.id) === event.itemId,
    );
    if (published === undefined || slot === undefined) return;
    if (slot.spec.target !== published.target || slot.spec.disabled === true) {
      return;
    }
    if (event.entryId === undefined) {
      if (
        clampLabel(slot.spec.label) !== published.item.label ||
        wireSymbol(slot.spec) !== published.item.symbol
      ) {
        return;
      }
      slot.element?.click();
      return;
    }
    const operation = menuOperation(published.item.menu, event.entryId);
    const current =
      slot.spec.menu === undefined
        ? null
        : menuOperation(menuFor(slot.spec.menu).sections, event.entryId);
    if (operation === null || operation !== current) return;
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

  const inLayer = (element: Element) => {
    const root = document.getElementById("root");
    if (root === null || !root.contains(element)) return true;
    for (const host of layerHosts) {
      if (host.contains(element)) return true;
    }
    return false;
  };

  function coverPresent(): boolean {
    if (slots.size === 0) return false;
    if (bodyPortals().some((portal) => showsContent(portal, 0))) return true;
    for (const host of layerHosts) {
      if (
        host.isConnected &&
        [...host.children].some((child) => showsContent(child, 0))
      ) {
        return true;
      }
    }
    return false;
  }

  const isRootDrawer = (element: Element) => {
    if (inLayer(element) || !element.hasAttribute("data-state")) return false;
    const position = window.getComputedStyle(element).position;
    return position === "fixed" || position === "absolute";
  };

  const tracksMotion = (element: Element) =>
    movesControls(element) || isRootDrawer(element);

  function motionRunning(): boolean {
    if (slots.size === 0 || typeof document.getAnimations !== "function") {
      return false;
    }
    return document.getAnimations().some((animation) => {
      const effect = animation.effect;
      if (animation.playState !== "running" || effect === null) return false;
      if (!Number.isFinite(Number(effect.getComputedTiming().endTime))) {
        return false;
      }
      return (
        "target" in effect &&
        effect.target instanceof Element &&
        tracksMotion(effect.target)
      );
    });
  }

  const onMotion = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (tracksMotion(target) || inLayer(target)) schedule();
  };

  const watchLayers = () => {
    if (hostObserver === null) return;
    hostObserver.disconnect();
    for (const layer of [...layerHosts, ...bodyPortals()]) {
      hostObserver.observe(layer, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: LAYER_ATTRIBUTES,
      });
    }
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
    const layers = new MutationObserver(() => {
      watchLayers();
      schedule();
    });
    layers.observe(document.body, { childList: true });
    layers.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    hostObserver = new MutationObserver(schedule);
    watchLayers();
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
    for (const type of MOTION_EVENTS) {
      document.addEventListener(type, onMotion, true);
    }
    document.addEventListener("visibilitychange", schedule);
    const unwatchMenuText = environment.watchMenuText(schedule);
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
      hostObserver?.disconnect();
      hostObserver = null;
      window.removeEventListener("resize", schedule);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
      for (const type of MOTION_EVENTS) {
        document.removeEventListener(type, onMotion, true);
      }
      document.documentElement.removeAttribute(COVERED_ATTRIBUTE);
      document.removeEventListener("visibilitychange", schedule);
      unwatchMenuText();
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
            publishNow();
            return;
          }
          schedule();
        },
      };
    },
    observeLayerHost(element) {
      layerHosts.add(element);
      watchLayers();
      if (slots.size > 0) schedule();
      return () => {
        layerHosts.delete(element);
        watchLayers();
        if (slots.size > 0) schedule();
      };
    },
    flush: publishNow,
  };
}
