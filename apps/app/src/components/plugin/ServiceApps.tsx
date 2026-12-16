import {
  createContext,
  createElement,
  useContext,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";
import { z } from "zod";
import {
  pluginServiceManifestSchema,
  sameServiceData,
} from "@bb/domain/plugin-service-contract";
import {
  readServiceEntry,
  ServiceGraph,
  type ServiceActivation,
  type ServiceSource,
  type OutletStore,
} from "@bb/plugin-runtime";
import {
  runWithPluginDomIsolation,
  runWithPluginDomIsolationAsync,
} from "@/lib/foreign-dom-mutation-guard";
import { PluginSlotMount } from "./PluginSlotMount";

type Root = ComponentType<{ children?: ReactNode }>;
type OutletProps = { id: string; name: string; props: object };
type Apply = (
  scope: ServiceActivation,
  host: {
    mount(root: Root): void;
    Outlet: ComponentType<OutletProps>;
    reconnect(refresh: () => void): () => void;
  },
) => unknown;
const exported = z.object({
  services: pluginServiceManifestSchema,
  apply: z.custom<Apply>((value) => typeof value === "function"),
});
const ancestors = createContext<readonly OutletStore[]>([]);

function Children({
  store,
  target,
  owner,
  props,
}: {
  store: OutletStore;
  target: string;
  owner: number;
  props: object;
}) {
  const parents = useContext(ancestors);
  const contributions = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
  );
  if (parents.includes(store)) return null;
  return (
    <ancestors.Provider value={[...parents, store]}>
      {contributions.map(({ pluginId, id, component, generation }) => {
        const Component = component as ComponentType<object>;
        return (
          <PluginSlotMount
            key={JSON.stringify([pluginId, id, generation])}
            pluginId={pluginId}
            slotKind={"service:" + target}
            slotId={id}
            crashResetKey={owner + ":" + generation}
            crashFallback={null}
          >
            <Component {...props} />
          </PluginSlotMount>
        );
      })}
    </ancestors.Provider>
  );
}

function startEffect(
  start: Parameters<ServiceActivation["effect"]>[0],
  pluginId: string,
  retain: ((id: string) => () => void) | undefined,
  report: (id: string, error: unknown) => void,
) {
  const release = retain?.(pluginId);
  try {
    const cleanup = runWithPluginDomIsolation(start, pluginId);
    if (cleanup !== undefined && typeof cleanup !== "function") {
      const invalid: unknown = cleanup;
      void Promise.resolve(invalid)
        .then(async (late) => {
          if (typeof late === "function")
            await runWithPluginDomIsolationAsync(() => late(), pluginId);
        })
        .catch((error) => report(pluginId, error));
      throw Error("App effects must start synchronously");
    }
    return async () => {
      try {
        if (cleanup) await runWithPluginDomIsolationAsync(cleanup, pluginId);
      } finally {
        release?.();
      }
    };
  } catch (error) {
    release?.();
    throw error;
  }
}

export class ServiceApps {
  readonly graph: ServiceGraph;
  private readonly roots = new Map<
    string,
    { Root: Root; generation: number }
  >();
  private generation = 0;
  private readonly changed = new Set<() => void>();
  private readonly refresh = new Set<() => void>();
  constructor(
    private readonly coreNames: ReadonlySet<string>,
    private readonly report: (pluginId: string, error: unknown) => void,
    private readonly retainCss?: (pluginId: string) => () => void,
  ) {
    this.graph = new ServiceGraph(report);
  }

  private notify() {
    for (const listener of [...this.changed]) listener();
  }
  subscribe = (listener: () => void) => {
    this.changed.add(listener);
    return () => {
      this.changed.delete(listener);
    };
  };
  root(id: string) {
    return this.roots.get(id);
  }
  reconnect() {
    for (const listener of [...this.refresh]) listener();
  }

  source(
    pluginId: string,
    manifest: unknown,
    load: (scope: ServiceActivation) => Promise<unknown>,
  ): ServiceSource {
    const entry = readServiceEntry(manifest, {
      pluginId,
      runtime: "app",
      coreNames: this.coreNames,
    });
    return {
      ...entry,
      apply: async (scope) => {
        const loaded = exported.parse(await load(scope));
        if (!sameServiceData(entry.manifest, loaded.services))
          throw Error(
            "App service declarations differ from the built manifest for " +
              pluginId,
          );
        const generation = ++this.generation;
        let registered = false;
        const host = {
          mount: (root: Root) => {
            if (registered || typeof root !== "function")
              throw Error("Invalid app root");
            registered = true;
            scope.effect(() => {
              this.roots.set(pluginId, { Root: root, generation });
              const remove = () => {
                if (this.roots.get(pluginId)?.generation !== generation) return;
                this.roots.delete(pluginId);
                this.notify();
              };
              scope.signal.addEventListener("abort", remove, { once: true });
              this.notify();
              return remove;
            });
          },
          Outlet({ id, name, props }: OutletProps) {
            const store = scope.outlet(id, name);
            return (
              <Children
                store={store}
                target={id + "/" + name}
                owner={generation}
                props={props}
              />
            );
          },
          reconnect: (listener: () => void) => {
            this.refresh.add(listener);
            return () => {
              this.refresh.delete(listener);
            };
          },
        };
        const { retainCss, report } = this;
        await loaded.apply(
          {
            ...scope,
            effect(start) {
              scope.effect(() =>
                startEffect(start, pluginId, retainCss, report),
              );
            },
          },
          host,
        );
      },
    };
  }
}

export function ServiceRoot({
  apps,
  pluginId,
  children,
}: {
  apps: ServiceApps;
  pluginId: string;
  children: ReactNode;
}) {
  const mount = useSyncExternalStore(apps.subscribe, () => apps.root(pluginId));
  if (!mount) return null;
  return (
    <PluginSlotMount
      pluginId={pluginId}
      slotKind="service"
      slotId="root"
      crashResetKey={String(mount.generation)}
    >
      {createElement(mount.Root, null, children)}
    </PluginSlotMount>
  );
}
