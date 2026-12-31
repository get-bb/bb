import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { SidebarThread } from "../model/sidebar-thread.js";
import {
  useSidebarArchivedThreads,
  useSidebarData,
} from "../model/use-sidebar-data.js";
import { useSidebarScrollArea } from "../ui/sidebar.js";
import { SIDEBAR_WINDOWED_NAV_ATTRIBUTE } from "../list/sidebarThreadShortcuts.js";
import { isNonImeKey } from "@/lib/ime-keyboard";

const NO_THREAD_IDS: readonly string[] = [];

const THREAD_ROW_TARGET_SELECTOR = "a[data-sidebar-thread-id]";

export const SIDEBAR_SELECTION_THREAD_IDS_ATTRIBUTE =
  "data-sidebar-selection-thread-ids";

const SELECTION_KEEPING_SELECTOR =
  '[data-sidebar-rename-row], [data-radix-popper-content-wrapper], [role="menu"]';

export interface ThreadSelectionModifiers {
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
}

export class ThreadSelectionStore {
  private selected: readonly string[] = NO_THREAD_IDS;
  private selectedSet: ReadonlySet<string> = new Set();
  private anchor: readonly string[] | null = null;
  private activeThreadId: string | null = null;
  private scrollElement: HTMLElement | null = null;
  private listedThreadsById: ReadonlyMap<string, SidebarThread> = new Map();
  private selectionThreads: readonly SidebarThread[] | null = null;
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSelected = (): readonly string[] => this.selected;

  getSelectionThreads = (): readonly SidebarThread[] => {
    this.selectionThreads ??= this.selected.flatMap((threadId) => {
      const thread = this.listedThreadsById.get(threadId);
      return thread === undefined ? [] : [thread];
    });
    return this.selectionThreads;
  };

  setListedThreads(threadsById: ReadonlyMap<string, SidebarThread>): void {
    if (threadsById === this.listedThreadsById) return;
    this.listedThreadsById = threadsById;
    const removed = new Set(
      this.selected.filter((threadId) => !threadsById.has(threadId)),
    );
    if (removed.size > 0) {
      this.remove(removed);
      return;
    }
    if (this.selected.length === 0) return;
    this.selectionThreads = null;
    for (const listener of this.listeners) listener();
  }

  isSelected(threadId: string): boolean {
    return this.selectedSet.has(threadId);
  }

  setActiveThreadId(threadId: string | null): void {
    this.activeThreadId = threadId;
  }

  setScrollElement(element: HTMLElement | null): void {
    this.scrollElement = element;
  }

  clear(): void {
    this.anchor = null;
    this.replace(NO_THREAD_IDS);
  }

  remove(threadIds: ReadonlySet<string>): void {
    if (this.anchor !== null) {
      const anchor = this.anchor.filter((threadId) => !threadIds.has(threadId));
      this.anchor = anchor.length > 0 ? anchor : null;
    }
    this.replace(this.selected.filter((threadId) => !threadIds.has(threadId)));
  }

  restoreActiveThreadFocus(): void {
    const focused = document.activeElement;
    const active = [
      ...document.querySelectorAll<HTMLAnchorElement>(
        THREAD_ROW_TARGET_SELECTOR,
      ),
    ].find(
      (element) => element.dataset.sidebarThreadId === this.activeThreadId,
    );
    if (active) active.focus({ preventScroll: true });
    else if (
      focused instanceof HTMLElement &&
      focused.matches(THREAD_ROW_TARGET_SELECTOR)
    )
      focused.blur();
  }

  handleClick(
    threadId: string,
    modifiers: ThreadSelectionModifiers,
    origin: Element,
  ): boolean {
    if (!modifiers.shiftKey) {
      this.anchor = [threadId];
      if (this.selected.length > 0) this.replace(NO_THREAD_IDS);
      return false;
    }
    return this.selectFromClick([threadId], modifiers, origin);
  }

  handleGroupClick(
    threadIds: readonly string[],
    modifiers: ThreadSelectionModifiers,
    origin: Element,
  ): boolean {
    if (!modifiers.shiftKey || threadIds.length === 0) return false;
    return this.selectFromClick(threadIds, modifiers, origin);
  }

  private selectFromClick(
    targets: readonly string[],
    modifiers: ThreadSelectionModifiers,
    origin: Element,
  ): boolean {
    const order = collectVisibleThreadIds(origin, this.scrollElement);
    const rank = new Map(order.map((threadId, index) => [threadId, index]));
    if (!modifiers.metaKey && !modifiers.ctrlKey) {
      const anchor =
        this.anchor ??
        (this.activeThreadId === null ? null : [this.activeThreadId]) ??
        targets;
      const anchorSpan = rankSpan(anchor, rank);
      const targetSpan = rankSpan(targets, rank);
      if (anchorSpan === null || targetSpan === null) {
        this.anchor = targets;
        this.replace(sortByOrder(new Set(targets), order));
        return true;
      }
      this.anchor = anchor;
      this.replace(
        order.slice(
          Math.min(anchorSpan.from, targetSpan.from),
          Math.max(anchorSpan.to, targetSpan.to) + 1,
        ),
      );
      return true;
    }
    const base = new Set(this.selected);
    if (
      base.size === 0 &&
      this.activeThreadId !== null &&
      rank.has(this.activeThreadId)
    ) {
      base.add(this.activeThreadId);
    }
    if (targets.every((threadId) => base.has(threadId))) {
      for (const threadId of targets) base.delete(threadId);
    } else {
      for (const threadId of targets) base.add(threadId);
    }
    this.anchor = targets;
    this.replace(sortByOrder(base, order));
    return true;
  }

  private replace(next: readonly string[]): void {
    if (
      next.length === this.selected.length &&
      next.every((threadId, index) => this.selected[index] === threadId)
    ) {
      return;
    }
    this.selected = next;
    this.selectedSet = new Set(next);
    this.selectionThreads = null;
    for (const listener of this.listeners) listener();
  }
}

function rankSpan(
  threadIds: readonly string[],
  rank: ReadonlyMap<string, number>,
): { from: number; to: number } | null {
  let from = Number.MAX_SAFE_INTEGER;
  let to = -1;
  for (const threadId of threadIds) {
    const index = rank.get(threadId);
    if (index === undefined) continue;
    from = Math.min(from, index);
    to = Math.max(to, index);
  }
  return to === -1 ? null : { from, to };
}

function sortByOrder(
  threadIds: ReadonlySet<string>,
  order: readonly string[],
): readonly string[] {
  const rank = new Map(order.map((threadId, index) => [threadId, index]));
  return [...threadIds].sort(
    (left, right) =>
      (rank.get(left) ?? Number.MAX_SAFE_INTEGER) -
      (rank.get(right) ?? Number.MAX_SAFE_INTEGER),
  );
}

export function collectVisibleThreadIds(
  origin: Element,
  scrollElement: HTMLElement | null,
): string[] {
  const overflow = origin.closest("[data-sidebar-overflow='true']");
  const root = overflow ?? scrollElement ?? origin.ownerDocument;
  const elements = root.querySelectorAll<HTMLElement>(
    `${THREAD_ROW_TARGET_SELECTOR}, [${SIDEBAR_WINDOWED_NAV_ATTRIBUTE}], [${SIDEBAR_SELECTION_THREAD_IDS_ATTRIBUTE}]`,
  );
  const seen = new Set<string>();
  const order: string[] = [];
  const push = (threadId: string) => {
    if (seen.has(threadId)) return;
    seen.add(threadId);
    order.push(threadId);
  };
  for (const element of elements) {
    if (element.closest("[data-sidebar-overflow='true']") !== overflow)
      continue;
    if (
      typeof element.checkVisibility === "function" &&
      !element.checkVisibility({ visibilityProperty: true })
    ) {
      continue;
    }
    if (element instanceof HTMLAnchorElement) {
      const threadId = element.dataset.sidebarThreadId;
      if (threadId) push(threadId);
      continue;
    }
    const selectionThreadIds = element.getAttribute(
      SIDEBAR_SELECTION_THREAD_IDS_ATTRIBUTE,
    );
    if (selectionThreadIds !== null) {
      for (const threadId of selectionThreadIds.split(" ")) {
        if (threadId) push(threadId);
      }
      continue;
    }
    const encoded = element.getAttribute(SIDEBAR_WINDOWED_NAV_ATTRIBUTE) ?? "";
    for (const pair of encoded.split(" ")) {
      const separator = pair.indexOf(":");
      if (separator > 0) push(pair.slice(0, separator));
    }
  }
  return order;
}

const ThreadSelectionContext = createContext(new ThreadSelectionStore());

export function ThreadSelectionProvider({
  activeThreadId,
  children,
}: {
  activeThreadId: string | null;
  children: ReactNode;
}) {
  const [store] = useState(() => new ThreadSelectionStore());
  useLayoutEffect(() => {
    store.setActiveThreadId(activeThreadId);
  }, [activeThreadId, store]);
  const scrollArea = useSidebarScrollArea();
  const scrollElement =
    scrollArea.kind === "sidebar" ? scrollArea.element : null;
  useLayoutEffect(() => {
    store.setScrollElement(scrollElement);
  }, [scrollElement, store]);
  const { projects } = useSidebarData();
  const { threads: archivedThreads } = useSidebarArchivedThreads();
  const listedThreadsById = useMemo(
    () =>
      new Map(
        [
          ...archivedThreads,
          ...projects.flatMap((project) => project.threads),
        ].map((thread) => [thread.id, thread] as const),
      ),
    [archivedThreads, projects],
  );
  useLayoutEffect(() => {
    store.setListedThreads(listedThreadsById);
  }, [listedThreadsById, store]);
  const hasSelection = useSyncExternalStore(
    store.subscribe,
    () => store.getSelected().length > 0,
  );
  useEffect(() => {
    if (!hasSelection) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        !isNonImeKey(event, "Escape") ||
        !event.isTrusted ||
        event.defaultPrevented
      )
        return;
      store.clear();
      store.restoreActiveThreadFocus();
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest(SELECTION_KEEPING_SELECTOR) !== null
      ) {
        return;
      }
      store.clear();
    };
    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [hasSelection, store]);
  return (
    <ThreadSelectionContext.Provider value={store}>
      {children}
    </ThreadSelectionContext.Provider>
  );
}

export function useThreadSelectionStore(): ThreadSelectionStore {
  return useContext(ThreadSelectionContext);
}

export function useIsThreadSelected(threadId: string): boolean {
  const store = useThreadSelectionStore();
  return useSyncExternalStore(store.subscribe, () =>
    store.isSelected(threadId),
  );
}

export function useAreThreadsSelected(threadIds: readonly string[]): boolean {
  const store = useThreadSelectionStore();
  return useSyncExternalStore(
    store.subscribe,
    () =>
      threadIds.length > 0 &&
      threadIds.every((threadId) => store.isSelected(threadId)),
  );
}

export function useIsSelectionHidingActiveRow(isActive: boolean): boolean {
  const store = useThreadSelectionStore();
  return useSyncExternalStore(
    store.subscribe,
    () => isActive && store.getSelected().length > 0,
  );
}

export function useMultiSelectionContaining(
  threadId: string,
): readonly string[] | null {
  const store = useThreadSelectionStore();
  return useSyncExternalStore(store.subscribe, () => {
    const selected = store.getSelected();
    return selected.length > 1 && store.isSelected(threadId) ? selected : null;
  });
}
