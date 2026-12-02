/**
 * The app shell's sidebar state: whether the threads (or settings) sidebar is shown, on a wide
 * screen as a column beside the main view and on a phone as a drawer over it. One provider, in
 * AppSidebarLayout; everything that toggles or reads the sidebar asks `useAppSidebar()`.
 */
import { createContext, use, useState, type ReactNode } from "react";

import { useIsMobile } from "~/hooks/useMediaQuery";

export type AppSidebarState = "expanded" | "collapsed";

export interface AppSidebarContextValue {
  /** Below the `md` breakpoint: the sidebar is a drawer and there is no rail. */
  isMobile: boolean;
  /** The wide screen's column is shown. */
  open: boolean;
  setOpen: (open: boolean) => void;
  /** The phone's drawer is open. */
  openMobile: boolean;
  setOpenMobile: (open: boolean) => void;
  /** Shows or hides whichever of the two this screen has. */
  toggleSidebar: () => void;
  /** Whether the sidebar this screen has is shown. */
  state: AppSidebarState;
}

const AppSidebarContext = createContext<AppSidebarContextValue | null>(null);

export function resolveAppSidebarState(input: {
  isMobile: boolean;
  open: boolean;
  openMobile: boolean;
}): AppSidebarState {
  return (input.isMobile ? input.openMobile : input.open) ? "expanded" : "collapsed";
}

export function AppSidebarProvider({
  children,
  defaultOpen = true,
}: {
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(defaultOpen);
  const [openMobile, setOpenMobile] = useState(false);
  const value: AppSidebarContextValue = {
    isMobile,
    open,
    setOpen,
    openMobile,
    setOpenMobile,
    toggleSidebar: () => (isMobile ? setOpenMobile((shown) => !shown) : setOpen((shown) => !shown)),
    state: resolveAppSidebarState({ isMobile, open, openMobile }),
  };
  return <AppSidebarContext value={value}>{children}</AppSidebarContext>;
}

export function useAppSidebar(): AppSidebarContextValue {
  const context = use(AppSidebarContext);
  if (!context) throw new Error("useAppSidebar must be used within an AppSidebarProvider.");
  return context;
}

/** Whether the sidebar this screen has is shown. */
export function useAppSidebarVisibility(): boolean {
  return useAppSidebar().state === "expanded";
}
