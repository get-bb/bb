import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useTransition,
  type ComponentPropsWithoutRef,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { useNavigate, type NavigateOptions } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { useStore } from "jotai";
import { useIsCompactViewport } from "@bb/shared-ui/hooks/use-compact-viewport";
import {
  getThreadRouteThreadId,
  isRoutePath,
  resolveRouteHref,
} from "@/lib/route-paths";
import { threadDetailBootstrapQueryOptions } from "@/hooks/queries/thread-queries";
import { getDesktopBrowserApi } from "@/lib/bb-desktop";
import { openPaneContentInSplit } from "@/lib/split-layout/openPaneContentInSplit";
import { paneContentForPathname } from "@/views/thread-detail/splitThreadNavigation";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";
import { usePublishPluginDetailOpener } from "@/components/plugin/plugin-detail-opener";

interface RouteNavigationProviderProps {
  children: ReactNode;
}

interface RouteAnchorProps extends Omit<ComponentPropsWithoutRef<"a">, "href"> {
  href: string | undefined;
}

interface RouteAnchorClickActionArgs {
  event: ReactMouseEvent<HTMLAnchorElement>;
}

interface RouteNavigateOptions {
  replace?: boolean;
  state?: NavigateOptions["state"];
}

type RouteNavigate = (path: string, options?: RouteNavigateOptions) => void;

interface RouteNavigation {
  navigate: RouteNavigate;
  navigateImmediately: RouteNavigate;
  openInSplit: (path: string) => boolean;
}

const RouteNavigationContext = createContext<RouteNavigation | null>(null);
export const RouteNavigationCallbackContext = createContext<
  (() => void) | null
>(null);
const PluginDetailRouteNavigationContext = createContext<
  ((pluginId: string) => boolean) | null
>(null);

const RouteNavigationPendingContext = createContext(false);

export function useIsRouteNavigationPending(): boolean {
  return useContext(RouteNavigationPendingContext);
}

export function useRouteNavigate(): RouteNavigate {
  return (
    useContext(RouteNavigationContext)?.navigate ?? navigateWithoutProvider
  );
}

export function useImmediateRouteNavigate(): RouteNavigate {
  return (
    useContext(RouteNavigationContext)?.navigateImmediately ??
    navigateWithoutProvider
  );
}

function navigateWithoutProvider(path: string): void {
  throw new Error(
    `route navigation: no <RouteNavigationProvider> above the caller (navigating to "${path}")`,
  );
}

function currentOrigin(): string | null {
  return typeof window === "undefined" ? null : window.location.origin;
}

type RouteAnchorClickAction = "navigate" | "split" | null;

function routeAnchorClickAction({
  event,
}: RouteAnchorClickActionArgs): RouteAnchorClickAction {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.altKey ||
    event.shiftKey
  ) {
    return null;
  }

  const target = event.currentTarget.getAttribute("target");
  if (target !== null && target !== "" && target !== "_self") {
    return null;
  }
  return event.metaKey || event.ctrlKey ? "split" : "navigate";
}

export function RouteNavigationProvider({
  children,
}: RouteNavigationProviderProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const store = useStore();
  const isCompact = useIsCompactViewport();
  const navigateRef = useRef(navigate);
  useLayoutEffect(() => {
    navigateRef.current = navigate;
  }, [navigate]);
  const [isNavigationPending, startNavigationTransition] = useTransition();
  const navigateImmediately = useCallback<RouteNavigate>(
    (path, options) => {
      const threadId = isCompact
        ? null
        : getThreadRouteThreadId(path.split(/[?#]/)[0] ?? path);
      if (threadId !== null) {
        void queryClient.prefetchQuery(
          threadDetailBootstrapQueryOptions(queryClient, threadId, {
            timelinePrefetch: true,
          }),
        );
      }
      if (options === undefined) {
        void navigateRef.current(path);
        return;
      }
      void navigateRef.current(path, options);
    },
    [isCompact, queryClient],
  );
  const navigateRoute = useCallback<RouteNavigate>(
    (path, options) => {
      startNavigationTransition(() => {
        navigateImmediately(path, options);
      });
    },
    [navigateImmediately, startNavigationTransition],
  );
  const openInSplit = useCallback<RouteNavigation["openInSplit"]>(
    (path) => {
      const content = paneContentForPathname(path.split(/[?#]/)[0] ?? path);
      if (content === null) return false;
      openPaneContentInSplit({
        store,
        navigate: navigateRoute,
        content,
        route: path,
        enabled: !isCompact,
      });
      return true;
    },
    [isCompact, navigateRoute, store],
  );
  useEffect(() => {
    const browserApi = getDesktopBrowserApi();
    if (browserApi === null) {
      return;
    }
    return browserApi.onOpenTab(({ url }) => {
      if (!isRoutePath({ path: url })) {
        return;
      }
      navigateRoute(url);
    });
  }, [navigateRoute]);

  const value = useMemo<RouteNavigation>(
    () => ({ navigate: navigateRoute, navigateImmediately, openInSplit }),
    [navigateImmediately, navigateRoute, openInSplit],
  );
  return (
    <RouteNavigationContext.Provider value={value}>
      <RouteNavigationPendingContext.Provider value={isNavigationPending}>
        {children}
      </RouteNavigationPendingContext.Provider>
    </RouteNavigationContext.Provider>
  );
}

export function PluginDetailRouteNavigationProvider({
  children,
  onOpenPluginDetail,
}: {
  children: ReactNode;
  onOpenPluginDetail: (pluginId: string) => boolean;
}) {
  const pane = useOptionalPaneContext();
  usePublishPluginDetailOpener(
    ({ pluginId }) => onOpenPluginDetail(pluginId),
    pane?.isFocused ?? true,
  );
  return (
    <PluginDetailRouteNavigationContext.Provider value={onOpenPluginDetail}>
      {children}
    </PluginDetailRouteNavigationContext.Provider>
  );
}

function anchorInScope(root: HTMLElement, anchor: HTMLAnchorElement): boolean {
  if (root.contains(anchor)) return true;
  const pluginId = root.getAttribute("data-bb-plugin");
  const overlay = anchor.closest("[data-bb-portaled-overlay]");
  return (
    pluginId !== null && overlay?.getAttribute("data-bb-plugin") === pluginId
  );
}

export function useRouteAnchorDelegate(): (
  event: ReactMouseEvent<HTMLElement>,
) => void {
  const navigation = useContext(RouteNavigationContext);
  const onNavigate = useContext(RouteNavigationCallbackContext);
  const openPluginDetail = useContext(PluginDetailRouteNavigationContext);
  return useCallback(
    (event) => {
      if (navigation === null || event.defaultPrevented) return;
      const anchor =
        event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>("a[href]")
          : null;
      if (anchor === null || !anchorInScope(event.currentTarget, anchor)) {
        return;
      }
      const target = anchor.getAttribute("target");
      if (target !== null && target !== "" && target !== "_self") return;
      if (event.button !== 0 || event.altKey || event.shiftKey) return;
      const origin = currentOrigin();
      if (origin === null) return;
      const route = resolveRouteHref({
        currentOrigin: origin,
        href: anchor.getAttribute("href") ?? "",
      });
      if (route === null) return;
      const content = paneContentForPathname(
        route.path.split(/[?#]/)[0] ?? route.path,
      );
      if (
        content?.kind === "plugin-detail" &&
        openPluginDetail?.(content.pluginId)
      ) {
        event.preventDefault();
        return;
      }
      const opensBeside =
        event.metaKey || event.ctrlKey || content?.kind === "plugin-detail";
      if (opensBeside) {
        if (navigation.openInSplit(route.path)) event.preventDefault();
        return;
      }
      event.preventDefault();
      onNavigate?.();
      navigation.navigate(route.path);
    },
    [navigation, onNavigate, openPluginDetail],
  );
}

export function RouteAnchor({
  href,
  onClick,
  rel,
  target,
  ...anchorProps
}: RouteAnchorProps) {
  const navigation = useContext(RouteNavigationContext);
  const onNavigate = useContext(RouteNavigationCallbackContext);
  const route = useMemo(() => {
    const origin = currentOrigin();
    return origin === null || href === undefined
      ? null
      : resolveRouteHref({ currentOrigin: origin, href });
  }, [href]);
  const handleClick = useCallback(
    (event: ReactMouseEvent<HTMLAnchorElement>): void => {
      onClick?.(event);
      if (route === null || navigation === null) {
        return;
      }
      const action = routeAnchorClickAction({ event });
      if (action === "split") {
        if (navigation.openInSplit(route.path)) event.preventDefault();
        return;
      }
      if (action === "navigate") {
        event.preventDefault();
        onNavigate?.();
        navigation.navigate(route.path);
      }
    },
    [navigation, onClick, onNavigate, route],
  );

  return (
    <a
      {...anchorProps}
      href={href}
      rel={route === null ? rel : undefined}
      target={route === null ? target : undefined}
      onClick={handleClick}
    />
  );
}
