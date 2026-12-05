/**
 * The app shell's sidebar: on a wide screen a column on the body wash beside the main view (and
 * the platform's rail, outside the app's frame), resizable from its edge (the width is kept in local storage) and folded away by the
 * toggle; on a phone an Astryx Drawer from the start edge.
 */
import { Drawer } from "@astryxdesign/core/Drawer";
import { ResizeHandle, useResizable } from "@astryxdesign/core/Resizable";
import * as Schema from "effect/Schema";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

import {
  getLocalStorageItem,
  removeLocalStorageItem,
  setLocalStorageItem,
} from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";
import {
  clampThreadSidebarWidth,
  resolveInitialThreadSidebarWidth,
  THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
} from "../threadSidebarWidth";
import { useAppSidebar } from "./appSidebar";

/** How wide the phone's drawer may be; Astryx keeps a strip of the page in sight beside it. */
const MOBILE_SIDEBAR_WIDTH = 400;

function readInitialWidth(): number {
  try {
    return resolveInitialThreadSidebarWidth(
      getLocalStorageItem(THREAD_SIDEBAR_WIDTH_STORAGE_KEY, Schema.Finite),
      window.innerWidth,
    );
  } catch (error) {
    console.error("Could not read persisted thread sidebar width.", error);
    return resolveInitialThreadSidebarWidth(null, window.innerWidth);
  }
}

export function ShellSidebar({
  label,
  minWidth,
  maxWidth,
  animate,
  children,
}: {
  /** The navigation landmark's name ("Inbox", "Settings"). */
  label: string;
  minWidth: number;
  maxWidth: number;
  /** Whether showing and hiding it slides (the panel animations setting). */
  animate: boolean;
  children: ReactNode;
}) {
  const { isMobile, open, openMobile, setOpenMobile } = useAppSidebar();

  if (isMobile) {
    return (
      <Drawer
        isOpen={openMobile}
        onOpenChange={setOpenMobile}
        label={label}
        side="start"
        width={MOBILE_SIDEBAR_WIDTH}
        padding={0}
        data-slot="sidebar"
        data-mobile="true"
        data-open={openMobile ? "" : undefined}
        data-swipe-sheet="" // a swipe may start here (agentsSwipe.ts)
      >
        <nav
          aria-label={label}
          data-app-sidebar=""
          className="flex h-full min-h-0 flex-col bg-sidebar pt-safe pb-safe pl-safe text-sidebar-foreground"
        >
          {children}
        </nav>
      </Drawer>
    );
  }

  return (
    <DesktopSidebar
      label={label}
      open={open}
      minWidth={minWidth}
      maxWidth={maxWidth}
      animate={animate}
    >
      {children}
    </DesktopSidebar>
  );
}

function DesktopSidebar({
  label,
  open,
  minWidth,
  maxWidth,
  animate,
  children,
}: {
  label: string;
  open: boolean;
  minWidth: number;
  maxWidth: number;
  animate: boolean;
  children: ReactNode;
}) {
  const columnRef = useRef<HTMLDivElement>(null);
  const resizable = useResizable({
    defaultSize: readInitialWidth(),
    minSize: minWidth,
    maxSize: Math.max(minWidth, maxWidth),
  });
  const width = clampThreadSidebarWidth(
    resizable.size,
    minWidth,
    Math.max(minWidth, maxWidth),
  );

  // The width is kept once a drag (or a key on the handle) settles.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        setLocalStorageItem(
          THREAD_SIDEBAR_WIDTH_STORAGE_KEY,
          resizable.size,
          Schema.Finite,
        );
      } catch (error) {
        console.error("Could not persist sidebar width.", error);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [resizable.size]);

  // A hidden sidebar is out of the tab order; focus inside it goes to the toggle first.
  useLayoutEffect(() => {
    const column = columnRef.current;
    if (!column) return;
    if (!open && column.contains(document.activeElement)) {
      document
        .querySelector<HTMLElement>('[data-sidebar="trigger"]')
        ?.focus({ preventScroll: true });
    }
    column.toggleAttribute("inert", !open);
  }, [open]);

  const resetWidth = () => {
    try {
      removeLocalStorageItem(THREAD_SIDEBAR_WIDTH_STORAGE_KEY);
    } catch (error) {
      console.error("Could not clear persisted thread sidebar width.", error);
    }
    resizable.resize(resolveInitialThreadSidebarWidth(null, window.innerWidth));
  };

  return (
    <>
      <div
        ref={columnRef}
        data-slot="sidebar"
        data-side="left"
        data-state={open ? "expanded" : "collapsed"}
        className="relative hidden h-full shrink-0 md:block"
      >
        <div
          data-slot="sidebar-gap"
          className={cn(
            "h-full overflow-hidden",
            animate &&
              "transition-[width] duration-(--panel-animation-duration) ease-out motion-reduce:transition-none",
          )}
          style={{ width: open ? width : 0 }}
        >
          <nav
            aria-label={label}
            data-app-sidebar=""
            className="flex h-full min-h-0 flex-col text-sidebar-foreground"
            style={{ width }}
          >
            {children}
          </nav>
        </div>
      </div>
      {open ? (
        <ResizeHandle
          resizable={resizable}
          label="Resize sidebar"
          isAlwaysVisible={false}
          className="hidden md:flex"
          onDoubleClick={resetWidth}
        />
      ) : null}
    </>
  );
}
