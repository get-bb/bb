import {
  createContext,
  createElement,
  useContext,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  describeServices,
  type Service,
  type Settings,
  type Slot,
} from "./contract.js";
import {
  context,
  snapshot,
  type Activation,
  type Reader,
  type ReadBase,
  type Base,
  type Cleanup,
  type Alias,
  type List,
  type Definition,
} from "./context.js";
import type { Input, Schema } from "./schema.js";
import { execute } from "./execute.js";
import type { ServiceClient } from "./surface.js";
import {
  projectState,
  type Observation,
  type Snapshot,
} from "./observations.js";
export type { Observation, Snapshot } from "./observations.js";
export type { Definition } from "./context.js";

type SlotOptions<Member> = Member extends { options: infer O extends Schema }
  ? { options: Input<O> }
  : { options?: never };

type Slots<S extends Service> = {
  readonly [
    K in keyof S["members"] as S["members"][K] extends Slot ? K : never
  ]: S["members"][K] extends Slot<infer Props>
    ? {
        add(
          item: { id: string; component: ComponentType<Props> } & SlotOptions<
            S["members"][K]
          >,
        ): void;
      }
    : never;
};
export type AppClient<S extends Service> = ServiceClient<S, "app"> & Slots<S>;
type ReadContext<I extends List> = {
  readonly [S in I[number] as Alias<S["id"]>]: AppClient<S>;
} & ReadBase<I, true>;
export type Context<
  I extends List,
  O extends List,
  P extends List,
  D extends Settings = {},
> = ReadContext<I> &
  Base<P, D> & {
    inject<const T extends readonly O[number][]>(
      services: T,
      start: (child: ReadContext<T>) => void | Cleanup,
    ): void;
  };

interface Host {
  mount(root: ComponentType<{ children?: ReactNode }>): void;
  Outlet: ComponentType<{ id: string; name: string; props: object }>;
  reconnect(refresh: () => void): () => void;
}
interface Bound {
  clients: ReadonlyMap<string, object>;
  signal: AbortSignal;
  host: Host;
}
const BoundContext = createContext<Bound | null>(null);
function useBound() {
  const value = useContext(BoundContext);
  if (!value) throw Error("Expected a mounted plugin component");
  value.signal.throwIfAborted();
  return value;
}

export function useObserve<T>(source: Observation<T>): Snapshot<T> {
  return useSyncExternalStore(source.subscribe, source.getSnapshot);
}

export function useService<S extends Service>(service: S): AppClient<S> {
  const client = useBound().clients.get(service.id);
  if (!client) throw Error("Undeclared service: " + service.id);
  return client as AppClient<S>;
}

export function Outlet<S extends Service, K extends keyof Slots<S> & string>({
  of,
  slot,
  props,
}: {
  of: S;
  slot: K;
  props: S["members"][K] extends Slot<infer Props> ? Props : never;
}) {
  const { host } = useBound();
  if (!props || typeof props !== "object") throw Error("Expected outlet props");
  return createElement(host.Outlet, { id: of.id, name: slot, props });
}

interface AppReader extends Reader {
  contribute(
    id: string,
    name: string,
    key: string,
    component: ComponentType<object>,
    options?: unknown,
  ): void;
}

function project(scope: AppReader, service: Service, bound: Bound) {
  const { id } = service;
  const calls = scope.get(id) as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  const client: Record<string, unknown> = {
    ...projectState(service, {
      signal: scope.signal,
      reconnect: bound.host.reconnect,
      queryWatches: true,
      watch: (name, refresh, query) =>
        scope.on(
          id,
          name,
          (target) => {
            if (target === undefined || typeof target === "string")
              refresh(target);
          },
          query?.args,
        ),
      read: (queries, signal) => {
        const reads = scope.get(id, signal) as typeof calls;
        return Promise.all(
          queries.map(async ({ key, name, args }) => {
            try {
              return { key, data: await reads[name](...args) };
            } catch (error) {
              return {
                key,
                error: error instanceof Error ? error.message : String(error),
              };
            }
          }),
        );
      },
    }),
  };
  for (const [name, member] of Object.entries(service.members)) {
    if (member.kind === "method" && service.runtime === "server") {
      client[name] = (...args: unknown[]) =>
        execute(member, args, () => calls[name](...args), scope.signal);
    } else if (
      member.kind === "method" ||
      (member.kind === "local" && service.runtime === "app")
    ) {
      client[name] = calls[name];
    }
    if (member.kind === "slot") {
      client[name] = Object.freeze({
        add({
          id: key,
          component,
          options,
        }: {
          id: string;
          component: ComponentType<object>;
          options?: unknown;
        }) {
          if (typeof component !== "function")
            throw Error("Expected a slot component");
          scope.contribute(
            id,
            name,
            key,
            function Contribution(props) {
              return createElement(
                BoundContext.Provider,
                { value: bound },
                createElement(component, props),
              );
            },
            options,
          );
        },
      });
    }
  }
  return Object.freeze(client);
}

type AppService = Service<string, Service["members"], "app">;
export function definePlugin<
  const I extends List = readonly [],
  const O extends List = readonly [],
  const P extends readonly AppService[] = readonly [],
  const D extends Settings = {},
>(definition: {
  readonly settings?: D;
  readonly inject?: I;
  readonly optional?: O;
  readonly provides?: P;
  apply(ctx: Context<I, O, P, D>): void | Promise<void>;
}): Definition {
  const entry = snapshot(definition);
  const { apply } = definition;
  return Object.freeze({
    services: describeServices(entry),
    apply(scope: Activation, host: Host) {
      const clients = new Map<string, object>();
      const root: Bound = { clients, signal: scope.signal, host };
      const children = new WeakMap<Reader, Map<string, object>>();
      const ctx = context(scope, entry, (reader, service) => {
        let current = reader === scope ? clients : children.get(reader);
        if (!current) {
          current = new Map();
          children.set(reader, current);
        }
        const bound = { clients: current, signal: reader.signal, host };
        const client = project(reader as AppReader, service, bound);
        current.set(service.id, client);
        return client;
      });
      host.mount(function Root({ children }) {
        return createElement(BoundContext.Provider, { value: root }, children);
      });
      return apply(ctx as unknown as Context<I, O, P, D>);
    },
  });
}
