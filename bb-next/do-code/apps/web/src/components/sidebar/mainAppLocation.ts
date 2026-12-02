import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

export function isSidebarUtilityPage(pathname: string) {
  return (
    pathname === "/settings" ||
    pathname.startsWith("/settings/") ||
    pathname.startsWith("/projects/") ||
    pathname === "/usage"
  );
}

// Where the threads were last: Back from a settings page, and where Search opens over.
let mainAppHref: string | null = null;

export function MainAppLocationTracker() {
  const href = useLocation({
    select: (location) =>
      isSidebarUtilityPage(location.pathname) || location.pathname === "/search"
        ? null
        : location.href,
  });
  useEffect(() => {
    if (href !== null) mainAppHref = href;
  }, [href]);
  return null;
}

/** do-code: back to the threads, at the thread (or new-thread page) that was last open. */
export function useNavigateToThreads() {
  const navigate = useNavigate();
  return (options?: { readonly replace?: boolean }) =>
    navigate({ href: mainAppHref ?? "/", ...(options?.replace ? { replace: true } : {}) });
}

export function useNavigateToMainApp() {
  const navigate = useNavigate();
  return () => navigate({ href: mainAppHref ?? "/" });
}
