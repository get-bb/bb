import { useAtomValue } from "@effect/atom-react";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useLocation } from "@tanstack/react-router";

import { getSwipeRightPanel, listenForSwipes, resolveSwipeAction } from "../doCodeSwipe"; // do-code
import { isRichTextBoldShortcut, resolveShortcutCommand } from "../keybindings";
import { isEditableFocused } from "../lib/editableFocus";
import { isPreviewFocused } from "../lib/previewFocus";
import { isTerminalFocused } from "../lib/terminalFocus";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { selectActiveRightPanel, useRightPanelStore } from "../rightPanelStore";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { keybindingsAtom } from "../state/server";
import {
  PanelAnimationSuppressionProvider,
  usePanelAnimationSettings,
  usePanelNavigationSuppression,
} from "../panelAnimations";
import { useThreadVisitedMigration } from "../hooks/useThreadVisitedMigration";
import ThreadSidebar from "./Sidebar";
import { SettingsSidebarNav } from "./settings/SettingsSidebarNav";
import { SidebarBrandWidthProbe, SidebarChromeHeader } from "./sidebar/SidebarChrome";
import { isChannelsPage, MainAppLocationTracker } from "./sidebar/mainAppLocation";
import { ChannelsSidebar } from "./channels/Channels";
import { useProject } from "../state/entities";
import {
  resolveThreadSidebarMaximumWidth,
  resolveThreadSidebarMinimumWidth,
} from "./threadSidebarWidth";
import { AppRail } from "./AppRail";
import { AppSidebarProvider, useAppSidebar } from "./shell/appSidebar";
import { ShellSidebar } from "./shell/ShellSidebar";
import { SidebarToggleButton } from "./shell/SidebarToggleButton";
import { useThreadRouteRef } from "../hooks/useThreadRouteTarget";

function subscribeToViewportWidth(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

function readViewportWidth(): number {
  return window.innerWidth;
}

function SidebarControl() {
  const usagePageOpen = useLocation({ select: (location) => location.pathname === "/usage" });
  // do-code: a place or a thread of Channels has its own way back to the list, in its head.
  const onChannelsPlace = useLocation({
    select: (location) => location.pathname.startsWith("/channels/"),
  });
  const keybindings = useAtomValue(keybindingsAtom);
  const { toggleSidebar, isMobile, openMobile } = useAppSidebar();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("[data-keybinding-capture]")
      ) {
        return;
      }
      if (
        isRichTextBoldShortcut(event) &&
        event.target instanceof HTMLElement &&
        event.target.closest('[data-composer-rich-text="true"]')
      ) {
        // The rich-text composer claims Mod+B for bold; the toggle stays
        // available everywhere else, including the plain-text composer.
        return;
      }
      if (
        resolveShortcutCommand(event, keybindings, { context: { usagePageOpen } }) !==
        "sidebar.toggle"
      )
        return;

      event.preventDefault();
      event.stopPropagation();
      toggleSidebar();
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [keybindings, toggleSidebar, usagePageOpen]);

  // do-code: on a wide screen the toggle is at the top of the rail (AppRail); this one is a
  // phone's, at the top left of the main view, and the shortcut above is everyone's.
  if (!isMobile || openMobile || onChannelsPlace) return null;
  return (
    <div
      className="fixed top-[var(--workspace-controls-top)] left-[var(--workspace-controls-left)] z-50 flex h-[var(--workspace-topbar-height)] items-center"
      data-sidebar-control=""
    >
      <SidebarToggleButton size="sm" />
    </div>
  );
}

// do-code: on a phone, swiping right opens the main sidebar and swiping left the thread's right
// panel; the opposite swipe closes whichever is open.
function SwipeNavigation() {
  const { isMobile, openMobile, setOpenMobile } = useAppSidebar();

  useEffect(() => {
    if (!isMobile) return;
    return listenForSwipes({
      isSidebarOpen: () => openMobile || getSwipeRightPanel()?.isOpen() === true,
      onSwipe: (direction) => {
        const rightPanel = getSwipeRightPanel();
        const action = resolveSwipeAction(direction, {
          leftOpen: openMobile,
          rightOpen: rightPanel ? rightPanel.isOpen() : null,
        });
        if (action === "open-left") setOpenMobile(true);
        else if (action === "close-left") setOpenMobile(false);
        else if (action === "open-right") rightPanel?.open();
        else if (action === "close-right") rightPanel?.close();
      },
    });
  }, [isMobile, openMobile, setOpenMobile]);

  return null;
}

// Moves through the app's route history like a browser's back/forward buttons.
function NavigationHistoryShortcuts() {
  const keybindings = useAtomValue(keybindingsAtom);
  const routeThreadRef = useThreadRouteRef();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("[data-keybinding-capture]")
      ) {
        return;
      }
      const command = resolveShortcutCommand(event, keybindings, {
        context: {
          terminalFocus: isTerminalFocused(),
          terminalOpen: routeThreadRef
            ? selectThreadTerminalUiState(
                useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
                routeThreadRef,
              ).terminalOpen
            : false,
          previewFocus: isPreviewFocused(),
          previewOpen: routeThreadRef
            ? selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, routeThreadRef) ===
              "preview"
            : false,
          editableFocus: isEditableFocused(event.target),
          modelPickerOpen: isModelPickerOpen(),
        },
      });
      if (command !== "navigation.back" && command !== "navigation.forward") return;

      event.preventDefault();
      event.stopPropagation();
      if (command === "navigation.back") window.history.back();
      else window.history.forward();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [keybindings, routeThreadRef]);

  return null;
}

// Settings swaps the thread sidebar out of the tree. Keep the lightweight
// project projection subscribed so returning to a draft never renders the
// zero-project state while the environment snapshot reconnects.
function ProjectProjectionRetention() {
  useProject();
  return null;
}

export function AppSidebarLayout({ children }: { children: ReactNode }) {
  return (
    <AppSidebarProvider>
      <AppShellFrame>{children}</AppShellFrame>
    </AppSidebarProvider>
  );
}

/**
 * The app shell, Astryx's "elevated" one: the rail and the sidebar stand on the body wash, and
 * the page (a ShellMain) is the one surface in front of them, a rounded container inset from the
 * window's edges on a wide screen and the whole window on a phone.
 */
function AppShellFrame({ children }: { children: ReactNode }) {
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings();
  useThreadVisitedMigration();
  const { isMobile, state, openMobile } = useAppSidebar();
  const pathname = useLocation({ select: (location) => location.pathname });
  const panelAnimationsSuppressed = usePanelNavigationSuppression(pathname);
  const routePanelAnimationsActive = panelAnimationsActive && !panelAnimationsSuppressed;
  const isOnSettings = pathname === "/settings" || pathname.startsWith("/settings/");
  // do-code: the rail's Channels tab has a sidebar of its own.
  const isOnChannels = isChannelsPage(pathname);
  // do-code: a plugin's page from the rail takes the threads list's place as well; the rail
  // stays. A phone has no rail, and its drawer is the way back, so it keeps the sidebar.
  const isOnPluginPage = pathname.startsWith("/plugins/") && !isMobile;
  // Subscribed rather than read once: the sidebar's widest must track the window's size.
  const viewportWidth = useSyncExternalStore(subscribeToViewportWidth, readViewportWidth);
  const [brandWidth, setBrandWidth] = useState(0);
  const sidebarMinimumWidth = resolveThreadSidebarMinimumWidth(brandWidth);
  const sidebarMaximumWidth = resolveThreadSidebarMaximumWidth(viewportWidth, sidebarMinimumWidth);
  const leftSidebar = isOnPluginPage ? "none" : state;

  return (
    <PanelAnimationSuppressionProvider value={panelAnimationsSuppressed}>
      <div
        className="app-shell flex h-dvh min-h-0 w-full bg-sidebar text-foreground"
        data-slot="sidebar-wrapper"
        data-sidebar-state={state}
        data-left-sidebar={leftSidebar}
        data-mobile-sheet={isMobile && openMobile ? "" : undefined}
        data-panel-animations={routePanelAnimationsActive ? "true" : "false"}
        style={{ "--panel-animation-duration": `${panelAnimationDurationMs}ms` } as CSSProperties}
      >
        <AppRail /> {/* do-code */}
        <SidebarBrandWidthProbe onWidthChange={setBrandWidth} />
        <ProjectProjectionRetention />
        {isOnPluginPage ? null : (
          <ShellSidebar
            label={isOnSettings ? "Settings" : isOnChannels ? "Channels" : "Inbox"}
            minWidth={sidebarMinimumWidth}
            maxWidth={sidebarMaximumWidth}
            animate={routePanelAnimationsActive}
          >
            {isOnSettings ? (
              <>
                <SidebarChromeHeader />
                <SettingsSidebarNav pathname={pathname} />
              </>
            ) : isOnChannels ? (
              <ChannelsSidebar />
            ) : (
              <ThreadSidebar />
            )}
          </ShellSidebar>
        )}
        {children}
        {isOnPluginPage ? null : <SidebarControl />}
        <SwipeNavigation /> {/* do-code */}
        <NavigationHistoryShortcuts />
        <MainAppLocationTracker />
      </div>
    </PanelAnimationSuppressionProvider>
  );
}
