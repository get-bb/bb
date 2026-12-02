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

let mainAppHref: string | null = null;
// do-code: where the inbox was last, for the rail's Inbox: not Channels, a plugin's page nor Team.
let threadsHref: string | null = null;

/** do-code: the Channels side of the rail. */
export const isChannelsPage = (pathname: string) =>
  pathname === "/channels" || pathname.startsWith("/channels/");

/** do-code: a page of the rail's other than the inbox: Channels, a plugin's page, or Team. */
export const isRailPage = (pathname: string) =>
  isChannelsPage(pathname) || pathname.startsWith("/plugins/") || pathname === "/team";

export function MainAppLocationTracker() {
  const href = useLocation({
    select: (location) => (isSidebarUtilityPage(location.pathname) ? null : location.href),
  });
  const pathname = useLocation({ select: (location) => location.pathname });
  useEffect(() => {
    if (href !== null) mainAppHref = href;
    if (href !== null && !isRailPage(pathname)) threadsHref = href;
  }, [href, pathname]);
  return null;
}

/** do-code: back to the threads, at the thread (or new-thread page) that was last open. */
export function useNavigateToThreads() {
  const navigate = useNavigate();
  return () => navigate({ href: threadsHref ?? "/" });
}

export function useNavigateToMainApp() {
  const navigate = useNavigate();
  return () => navigate({ href: mainAppHref ?? "/" });
}
