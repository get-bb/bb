import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { ExperimentalPluginActionContext } from "@get-bb/plugin-sdk";
import {
  getFocusedAppNavigationSurface,
  useAppNavigationHost,
  type ResolvedAppNavigationHostCapabilities,
} from "@/lib/app-navigation-host";
import { getActiveComposerHandle } from "@/lib/active-composer";
import {
  usePluginActionContextBinder,
  type BindPluginActionContext,
} from "@/lib/plugin-navigation-hooks";
import {
  createPluginPanelController,
  withRetiredPanelAlias,
} from "@/lib/plugin-panel-controller";

function unavailable<T extends object>(pluginId: string, name: string): T {
  return new Proxy({} as T, {
    get(_target, property) {
      throw new Error(
        `Plugin ${pluginId} used ${name}.${String(property)} outside PluginActionContextProvider`,
      );
    },
  });
}

function unavailableRequest(
  pluginId: string,
  name: string,
): () => Promise<void> {
  return () =>
    Promise.reject(
      new Error(
        `Plugin ${pluginId} used ${name} outside PluginActionContextProvider`,
      ),
    );
}

export function unavailablePluginActionContext(
  pluginId: string,
): ExperimentalPluginActionContext {
  return {
    sdk: unavailable(pluginId, "sdk"),
    navigate: unavailable(pluginId, "navigate"),
    panel: unavailable(pluginId, "panel"),
    composer: getActiveComposerHandle(pluginId),
    threadRequests: {
      requestArchive: unavailableRequest(
        pluginId,
        "threadRequests.requestArchive",
      ),
      requestDelete: unavailableRequest(
        pluginId,
        "threadRequests.requestDelete",
      ),
    },
  };
}

const bindPanelOnly: BindPluginActionContext = (pluginId, host) =>
  withRetiredPanelAlias({
    ...unavailablePluginActionContext(pluginId),
    panel: createPluginPanelController(pluginId, () => host().panel),
  });

const PluginActionContextBinderContext =
  createContext<BindPluginActionContext>(bindPanelOnly);

let focused: ((id: string) => ExperimentalPluginActionContext) | undefined;
export function focusedPluginActions(id: string) {
  if (!focused) throw new Error("No app navigation host");
  return focused(id);
}
export function PluginActionContextProvider({
  children,
}: {
  children: ReactNode;
}) {
  const bind = usePluginActionContextBinder();
  const host = useAppNavigationHost();
  useLayoutEffect(() => {
    const current = bindFocusedSurfaceActionContext(bind, host);
    focused = current;
    return () => {
      if (focused === current) focused = undefined;
    };
  }, [bind, host]);
  return (
    <PluginActionContextBinderContext.Provider value={bind}>
      {children}
    </PluginActionContextBinderContext.Provider>
  );
}

export function useBindPluginActionContext(): BindPluginActionContext {
  return useContext(PluginActionContextBinderContext);
}

export function useSurfacePluginActionContext(): (
  pluginId: string,
) => ExperimentalPluginActionContext {
  const navigationHost = useAppNavigationHost();
  const latestNavigationHost = useRef(navigationHost);
  useLayoutEffect(() => {
    latestNavigationHost.current = navigationHost;
  });
  const bindPluginActionContext = useBindPluginActionContext();
  const [actionContext] = useState(() => {
    const bound = new Map<string, ExperimentalPluginActionContext>();
    return (pluginId: string) => {
      const existing = bound.get(pluginId);
      if (existing !== undefined) return existing;
      const context = bindPluginActionContext(
        pluginId,
        () => latestNavigationHost.current,
      );
      bound.set(pluginId, context);
      return context;
    };
  });
  return actionContext;
}

export function bindFocusedSurfaceActionContext(
  bind: BindPluginActionContext,
  host: ResolvedAppNavigationHostCapabilities,
): (pluginId: string) => ExperimentalPluginActionContext {
  return (pluginId) =>
    bind(pluginId, () => getFocusedAppNavigationSurface() ?? host);
}
