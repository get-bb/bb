import { useState } from "react";
import { matchPath, useLocation } from "react-router-dom";
import {
  getRootComposeRoutePath,
  isToolsRoutePath,
  SETTINGS_ROUTE_PATH,
  LEGACY_PROJECT_SETTINGS_ROUTE_PATH,
} from "@/lib/route-paths";

interface AppSettingsRouteMemory {
  appRoutePath: string;
  settingsRoutePath: string;
  sectionBackRoutePath: string;
}

function getLocationRoutePath(location: {
  pathname: string;
  search: string;
  hash: string;
}): string {
  return `${location.pathname}${location.search}${location.hash}`;
}

function isSettingsRoutePath(pathname: string): boolean {
  return (
    matchPath(`${SETTINGS_ROUTE_PATH}/*`, pathname) !== null ||
    matchPath(LEGACY_PROJECT_SETTINGS_ROUTE_PATH, pathname) !== null
  );
}

export interface AppSettingsRoute {
  routePath: string;
  isSettingsRoute: boolean;
  isSectionRoute: boolean;
}

export interface AppSettingsRouteMemoryState {
  lastAppRoutePath: string;
  lastCoreAppRoutePath: string;
  lastSettingsRoutePath: string;
}

export function classifyAppSettingsRoute(
  location: {
    pathname: string;
    search: string;
    hash: string;
  },
  routeOwnsSidebar: boolean,
): AppSettingsRoute {
  const isSettingsRoute = isSettingsRoutePath(location.pathname);
  return {
    routePath: getLocationRoutePath(location),
    isSettingsRoute,
    isSectionRoute:
      !isSettingsRoute &&
      (routeOwnsSidebar || isToolsRoutePath(location.pathname)),
  };
}

export function createAppSettingsRouteMemory(
  route: AppSettingsRoute,
): AppSettingsRouteMemoryState {
  return {
    lastAppRoutePath: route.isSettingsRoute
      ? getRootComposeRoutePath()
      : route.routePath,
    lastCoreAppRoutePath:
      route.isSettingsRoute || route.isSectionRoute
        ? getRootComposeRoutePath()
        : route.routePath,
    lastSettingsRoutePath: route.isSettingsRoute
      ? route.routePath
      : SETTINGS_ROUTE_PATH,
  };
}

export function advanceAppSettingsRouteMemory(
  state: AppSettingsRouteMemoryState,
  route: AppSettingsRoute,
): AppSettingsRouteMemoryState {
  if (route.isSettingsRoute) {
    return { ...state, lastSettingsRoutePath: route.routePath };
  }
  if (route.isSectionRoute) {
    return { ...state, lastAppRoutePath: route.routePath };
  }
  return {
    ...state,
    lastAppRoutePath: route.routePath,
    lastCoreAppRoutePath: route.routePath,
  };
}

export function resolveAppSettingsRouteMemory(
  state: AppSettingsRouteMemoryState,
  route: AppSettingsRoute,
): AppSettingsRouteMemory {
  return {
    appRoutePath: route.isSettingsRoute
      ? state.lastAppRoutePath
      : route.routePath,
    settingsRoutePath: route.isSettingsRoute
      ? route.routePath
      : state.lastSettingsRoutePath,
    sectionBackRoutePath: !route.isSectionRoute
      ? route.routePath
      : state.lastCoreAppRoutePath === route.routePath
        ? getRootComposeRoutePath()
        : state.lastCoreAppRoutePath,
  };
}

interface TrackedRoute {
  route: AppSettingsRoute;
  previous: AppSettingsRouteMemoryState | null;
  memory: AppSettingsRouteMemoryState;
}

export function trackAppSettingsRoute(
  tracked: TrackedRoute | null,
  route: AppSettingsRoute,
): TrackedRoute {
  const samePath = tracked?.route.routePath === route.routePath;
  if (
    samePath &&
    tracked.route.isSettingsRoute === route.isSettingsRoute &&
    tracked.route.isSectionRoute === route.isSectionRoute
  )
    return tracked;
  const previous = samePath ? tracked.previous : (tracked?.memory ?? null);
  return {
    route,
    previous,
    memory:
      previous === null
        ? createAppSettingsRouteMemory(route)
        : advanceAppSettingsRouteMemory(previous, route),
  };
}

export function useAppSettingsRouteMemory(
  routeOwnsSidebar: boolean,
): AppSettingsRouteMemory {
  const route = classifyAppSettingsRoute(useLocation(), routeOwnsSidebar);
  const [tracked, setTracked] = useState(() =>
    trackAppSettingsRoute(null, route),
  );
  const next = trackAppSettingsRoute(tracked, route);
  if (next !== tracked) setTracked(next);
  return resolveAppSettingsRouteMemory(next.memory, route);
}
