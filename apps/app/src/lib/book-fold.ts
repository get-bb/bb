import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { useAtom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
import { useMediaQuery } from "@bb/shared-ui/hooks/use-media-query";
import { createLocalStorageEnumStorage } from "@/lib/browser-storage";

export const BOOK_FOLD_QUERY = "(horizontal-viewport-segments: 2)";
export const PAGE_PAIR_QUERY =
  "(hover: none) and (pointer: coarse) and (max-width: 1079px)";
export const BOOK_FOLD_LEADING_PAGE_WIDTH = "var(--bb-fold-start)";

export type PageLayout = "fold" | "pair";

export function usePageLayout(): PageLayout | null {
  const hasTwoPages = useMediaQuery(BOOK_FOLD_QUERY);
  const isNarrowTouchScreen = useMediaQuery(PAGE_PAIR_QUERY);
  const isCompactViewport = useIsCompactViewport();
  if (isCompactViewport) return null;
  if (hasTwoPages) return "fold";
  return isNarrowTouchScreen ? "pair" : null;
}

export function useBookFold(): boolean {
  return usePageLayout() === "fold";
}

export type BookFoldCompanion = "panel" | "list";

function isBookFoldCompanion(value: string): value is BookFoldCompanion {
  return value === "panel" || value === "list";
}

const bookFoldCompanionAtom = atomWithStorage<BookFoldCompanion>(
  "bb.book-fold.companion",
  "panel",
  createLocalStorageEnumStorage(isBookFoldCompanion),
  { getOnInit: true },
);

export interface BookFoldPanelVisibility {
  closeDrawer: () => void;
  isDrawerVisible: boolean;
  openDrawer: () => void;
  toggleDrawer: () => void;
}

export function useBookFoldPanelVisibility(): BookFoldPanelVisibility {
  const [companion, setCompanion] = useAtom(bookFoldCompanionAtom);
  const openDrawer = useCallback(() => setCompanion("panel"), [setCompanion]);
  const closeDrawer = useCallback(() => setCompanion("list"), [setCompanion]);
  const toggleDrawer = useCallback(
    () => setCompanion((current) => (current === "panel" ? "list" : "panel")),
    [setCompanion],
  );
  return useMemo(
    () => ({
      closeDrawer,
      isDrawerVisible: companion === "panel",
      openDrawer,
      toggleDrawer,
    }),
    [closeDrawer, companion, openDrawer, toggleDrawer],
  );
}

export interface BookFoldPanel {
  open: boolean;
  show: () => void;
}

const bookFoldPanels = new Map<symbol, BookFoldPanel>();
const bookFoldPanelListeners = new Set<() => void>();
let bookFoldPanelSnapshot: BookFoldPanel | null = null;

function showFirstBookFoldPanel(): void {
  const [panel] = bookFoldPanels.values();
  panel?.show();
}

function publishBookFoldPanels(): void {
  const panels = [...bookFoldPanels.values()];
  const open = panels.some((panel) => panel.open);
  const current = bookFoldPanelSnapshot;
  if (panels.length === 0) {
    if (current === null) return;
    bookFoldPanelSnapshot = null;
  } else {
    if (current?.open === open) return;
    bookFoldPanelSnapshot = { open, show: showFirstBookFoldPanel };
  }
  for (const listener of bookFoldPanelListeners) listener();
}

function registerBookFoldPanel(panel: BookFoldPanel): () => void {
  const key = Symbol("book-fold-panel");
  bookFoldPanels.set(key, panel);
  publishBookFoldPanels();
  return () => {
    bookFoldPanels.delete(key);
    publishBookFoldPanels();
  };
}

export function useBookFoldPanelRegistration(
  panel: BookFoldPanel | null,
): void {
  const isRegistered = panel !== null;
  const open = panel?.open ?? false;
  const latestRef = useRef(panel);
  const entryRef = useRef<BookFoldPanel | null>(null);
  useLayoutEffect(() => {
    latestRef.current = panel;
  });
  useLayoutEffect(() => {
    if (!isRegistered) return;
    const entry: BookFoldPanel = {
      open: latestRef.current?.open ?? false,
      show: () => latestRef.current?.show(),
    };
    entryRef.current = entry;
    const unregister = registerBookFoldPanel(entry);
    return () => {
      entryRef.current = null;
      unregister();
    };
  }, [isRegistered]);
  useLayoutEffect(() => {
    const entry = entryRef.current;
    if (entry === null || entry.open === open) return;
    entry.open = open;
    publishBookFoldPanels();
  }, [open]);
}

function keepStoredPanelState(): void {}

export function useBookFoldThreadPlaceholder({
  holdsThreadPage,
  isStoredPanelOpen,
}: {
  holdsThreadPage: boolean;
  isStoredPanelOpen: boolean;
}): void {
  const layout = usePageLayout();
  const { isDrawerVisible, openDrawer } = useBookFoldPanelVisibility();
  const placeholder = useMemo<BookFoldPanel | null>(() => {
    if (!holdsThreadPage || layout === null) return null;
    return layout === "fold"
      ? { open: isDrawerVisible, show: openDrawer }
      : { open: isStoredPanelOpen, show: keepStoredPanelState };
  }, [holdsThreadPage, isDrawerVisible, isStoredPanelOpen, layout, openDrawer]);
  useBookFoldPanelRegistration(placeholder);
}

function subscribeBookFoldPanel(listener: () => void): () => void {
  bookFoldPanelListeners.add(listener);
  return () => {
    bookFoldPanelListeners.delete(listener);
  };
}

function getBookFoldPanel(): BookFoldPanel | null {
  return bookFoldPanelSnapshot;
}

export function useBookFoldPanel(): BookFoldPanel | null {
  return useSyncExternalStore(
    subscribeBookFoldPanel,
    getBookFoldPanel,
    () => null,
  );
}

export type BookFoldSpread = "list" | "panel";

export interface BookFoldSidebar {
  spread: BookFoldSpread | null;
  open: boolean;
  overlay: boolean;
}

export function resolveBookFoldSidebar({
  layout,
  isOverlayOpen,
  isSidebarOpen,
  panel,
}: {
  layout: PageLayout | null;
  isOverlayOpen: boolean;
  isSidebarOpen: boolean;
  panel: Pick<BookFoldPanel, "open"> | null;
}): BookFoldSidebar {
  if (layout !== null && panel?.open === true) {
    return { spread: "panel", open: isOverlayOpen, overlay: true };
  }
  if (layout === "fold") {
    return { spread: "list", open: true, overlay: false };
  }
  return { spread: null, open: isSidebarOpen, overlay: false };
}
