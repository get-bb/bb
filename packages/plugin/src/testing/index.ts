import { experimental_makePanelController } from "@get-bb/plugin-sdk/testing";
import type { ExperimentalPanelController } from "@get-bb/plugin-sdk";
import type { ComposerApi } from "@get-bb/plugin-sdk/internal/graph-types";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { acceptedSettings } from "@get-bb/plugin-sdk/internal/host-policy";
import {
  localKey,
  type GraphService,
} from "@get-bb/plugin-sdk/internal/graph-contract";
import {
  applyGraphEntry,
  createProvider,
  parseGraphEntry,
  withoutExperiment,
  type Consumer,
  type GraphProvider,
  type GraphPublication,
} from "@get-bb/plugin-sdk/internal/graph-runtime";
import {
  bindBackground,
  createServerEnv,
  readEntrySettings,
  settingsParts,
  testGraph,
  type TestGraph,
} from "@get-bb/plugin-sdk/internal/graph-server";
import type {
  Caller,
  Client,
  Implementation,
  On,
  Provided,
  Service,
} from "../contract.js";
import {
  coreEvents,
  coreProvider,
  coreServiceIds,
} from "../internal/core-services.js";
import type { ServerPlugin } from "../server.js";

export * from "@get-bb/plugin-sdk/testing";

/** What bb adds to the input of an action, for a test that runs one itself. */
export interface ActionContext {
  panel: ExperimentalPanelController;
  /** Only the actions of a composer and of a message get one. */
  composer: ComposerApi | null;
}
/** The panel records what it is asked to do, and there is no composer, unless you pass them. */
export function makeActionContext(
  context: Partial<ActionContext> = {},
): ActionContext {
  return {
    panel: context.panel ?? experimental_makePanelController(),
    composer: context.composer ?? null,
  };
}

/** Shared with `renderSlot`, which is built apart from this file. */
const fake = Symbol.for("bb.plugin.fake-service");
/** A stand-in for a service, with the provider's side so a test can emit and refresh. */
export type FakeService<S extends Service> = Provided<S> & AnyFake;
interface AnyFake {
  readonly [fake]: GraphProvider;
}
/** What `renderSlot` needs from a fake: answers to calls, and news of a refresh. */
export interface Served {
  readonly handlers: Readonly<
    Record<string, (input: unknown) => Promise<unknown>>
  >;
  readonly invalidated: Set<(tags: readonly string[]) => void>;
}
/** What `renderSlot` needs from the fake of an app service. */
export interface ServedInApp {
  readonly key: string;
  readonly model: object;
}
/** A machine service is faked as its callers see it: the machine id comes first. */
type Fake<S extends Service> = string extends keyof S["members"]
  ? object
  : S["on"] extends "host"
    ? Client<S>
    : Implementation<S>;

const run = async (_label: string, work: () => unknown) => work();

function serve(
  { service }: GraphProvider,
  { handlers }: GraphPublication,
  invalidated: Served["invalidated"],
): Served {
  return {
    handlers: Object.fromEntries(
      Object.entries(handlers).map(([method, handle]) => [
        method,
        (input: unknown) =>
          handle(input, {
            plugin: service.id.split("/")[0]!,
            user: null,
            signal: new AbortController().signal,
          }),
      ]),
    ),
    invalidated,
  };
}

/** Stand in for another plugin, or for part of bb. */
export function fakeService<S extends Service>(
  service: S,
  implementation:
    | Partial<Fake<S>>
    | ((caller: Caller) => Partial<Fake<S>>) = {},
): FakeService<S> {
  const graph = service as unknown as GraphService;
  if (service.on === "host")
    return {
      [fake]: {
        service: graph,
        client: () => complete(graph, implementation),
        listen() {
          throw new Error(
            "Emit machine events with harness.behavior.experimental_emitHostSignal",
          );
        },
      },
    } as unknown as FakeService<S>;
  if (service.on === "app")
    return {
      [fake]: {
        service: graph,
        inApp: {
          key: localKey(graph),
          model: complete(graph, implementation),
        } satisfies ServedInApp,
      },
    } as unknown as FakeService<S>;
  const invalidated: Served["invalidated"] = new Set();
  const { provider, provided, publication } = createProvider(
    graph,
    typeof implementation === "function"
      ? (caller: Caller) => complete(graph, implementation(caller))
      : complete(graph, implementation),
    {
      plugin: service.id.split("/")[0]!,
      signal: new AbortController().signal,
      live: () => true,
      whenLive: (start) => start(),
      invoke: run,
      invalidate(tags) {
        for (const tell of invalidated) tell(tags);
      },
      publish: () => {},
    },
  );
  const served = serve(provider, publication, invalidated);
  return Object.assign({ ...provided } as unknown as Provided<S>, {
    [fake]: Object.assign(provider, { served }),
  });
}
/** A test only has to fill in what the plugin uses. */
function complete(service: GraphService, implementation: object): object {
  const missing = (name: string) => () => {
    throw new Error(`The fake "${service.id}" has no "${name}"`);
  };
  if (service.core)
    return new Proxy(implementation, {
      get: (target, key) =>
        key in target || typeof key !== "string" || key === "then"
          ? Reflect.get(target, key)
          : missing(key),
    });
  return Object.fromEntries(
    Object.entries(service.members)
      .filter(
        ({ 1: { kind } }) =>
          kind !== "event" && kind !== "hook" && kind !== "slot",
      )
      .map(([name]) => {
        const own: unknown = Reflect.get(implementation, name);
        return [
          name,
          typeof own === "function"
            ? own.bind(implementation)
            : (own ?? missing(name)),
        ];
      }),
  );
}

export interface StartedPlugin {
  /** Call a service this plugin provides, as the plugin `caller`. */
  service<S extends Service>(service: S, caller?: string): Client<S>;
  /** Listen to the events and hooks of a service this plugin provides, as `caller`. */
  listener<S extends Service>(service: S, caller?: string): On<readonly [S]>;
  /** What this plugin provides, for `renderSlot` to test its app entry against the real server entry. */
  readonly services: readonly AnyFake[];
  /** Make an `optional` service available, or put another one in its place. */
  offer(fake: AnyFake): void;
  /** Take away a service that `services` or `offer` made available. */
  withdraw(service: Service): void;
  /** Stop this version: abort its signal and run its cleanups. */
  stop(): Promise<void>;
}

/**
 * Apply a server entry to a `createFakePluginHost` host. Services the entry
 * injects come from `services`, and otherwise from the fake host.
 */
export async function startPlugin(
  definition: ServerPlugin,
  {
    bb = createFakePluginHost().bb,
    services = [],
    settings = {},
  }: {
    /** Defaults to a new fake host. Pass one to inspect it or to run commands. */
    bb?: BbPluginApi;
    services?: readonly AnyFake[];
    settings?: Readonly<Record<string, string | number | boolean>>;
  } = {},
): Promise<StartedPlugin> {
  const parsed = parseGraphEntry(definition, "server");
  const entry =
    parsed.experiment === undefined ||
    bb.experimental_experiment(parsed.experiment)
      ? parsed
      : withoutExperiment(parsed);
  const host = (bb as BbPluginApi & { [testGraph]?: TestGraph })[testGraph];
  if (!host) throw new Error("startPlugin needs a createFakePluginHost host");
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const released = new AbortController();
  const fakes = new Map(
    services.map((service) => [service[fake].service.id, service[fake]]),
  );
  const own = new Map<string, GraphProvider>();
  const started: AnyFake[] = [];
  const invalidated: Served["invalidated"] = new Set();
  const cleanups: (() => void | Promise<void>)[] = [];
  const observers = new Set<() => void>();
  let waiting: (() => void)[] | undefined = [];
  const live = () => !waiting && !signal.aborted;
  const available = ({ id, on }: GraphService) =>
    fakes.has(id) || on === "host" || coreServiceIds.has(id);

  const {
    descriptors,
    required,
    live: inPlace,
    kept,
  } = readEntrySettings(entry.settings);
  const accepted = descriptors as Parameters<typeof bb.settings.define>[0];
  const stored = bb.settings.define(accepted);
  const values: Record<string, unknown> = {
    ...acceptedSettings(accepted, await stored.get(), kept),
    ...settings,
  };
  const unset = required.find(
    (key) => values[key] === undefined || values[key] === "",
  );
  if (unset !== undefined)
    throw new Error(
      `The setting "${unset}" is required, so bb waits for it before it starts this plugin`,
    );

  const real = createServerEnv(entry, {
    api: bb,
    signal,
    products: host.products(signal, live),
    hooks: host.hooks,
    coreEvents,
    order: bb.pluginId,
    ...settingsParts(values, inPlace, {
      onChange: (listener) => stored.onChange(listener),
      save: (next) => stored.experimental_set(next as never),
      invoke: run,
    }),
    registering: () => waiting !== undefined,
    live,
    invoke: run,
    provider(service) {
      if (coreServiceIds.has(service.id))
        return coreProvider(
          service,
          (scope) => ({
            api: bb,
            products: host.products(scope, live),
            background: bindBackground(
              bb.background,
              scope,
              () => waiting !== undefined,
            ),
          }),
          released.signal,
        );
      throw new Error(
        `"${service.id}" is not available. Pass fakeService(...) in services.`,
      );
    },
    machineOwner: () => bb,
    observe(wanted, setup) {
      let child: AbortController | undefined;
      let previous: unknown[] = [];
      const check = () => {
        const next = wanted.map((service) =>
          available(service) ? (fakes.get(service.id) ?? service.id) : null,
        );
        if (child && next.every((value, index) => value === previous[index]))
          return;
        previous = next;
        child?.abort();
        child = undefined;
        if (signal.aborted || next.includes(null)) return;
        child = new AbortController();
        setup(AbortSignal.any([signal, child.signal]), env.resolve);
      };
      const stop = () => {
        observers.delete(check);
        child?.abort();
      };
      observers.add(check);
      if (waiting)
        waiting.push(() => {
          if (observers.has(check)) check();
        });
      else check();
      return stop;
    },
    registerRpc: (contract, handlers, options) =>
      bb.rpc.register(contract, handlers, options),
    provided(provider, publication) {
      own.set(provider.service.id, provider);
      started.push({
        [fake]: Object.assign(Object.create(provider) as GraphProvider, {
          served: serve(provider, publication, invalidated),
        }),
      });
    },
    whenLive(start) {
      if (waiting) waiting.push(start);
      else start();
    },
    onStop: (cleanup) => void cleanups.push(cleanup),
  });
  const env: typeof real = {
    ...real,
    invalidate(tags) {
      real.invalidate(tags);
      for (const tell of invalidated) tell(tags);
    },
    resolve: (service) => fakes.get(service.id) ?? real.resolve(service),
  };
  let stopping: Promise<void> | undefined;
  const stop = () =>
    (stopping ??= (async () => {
      lifetime.abort();
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
      released.abort();
    })());
  try {
    await applyGraphEntry(entry, env);
    const starts = waiting;
    waiting = undefined;
    for (const start of starts) start();
  } catch (error) {
    await stop();
    throw error;
  }
  bb.onDispose(stop);
  const consumer = (plugin: string): Consumer => ({
    plugin,
    signal,
    order: plugin,
    live,
    invoke: run,
  });
  const provided = ({ id }: Service) => {
    const provider = own.get(id);
    if (!provider) throw new Error(`This plugin does not provide "${id}"`);
    return provider;
  };
  return {
    service: <S extends Service>(service: S, caller = "test") =>
      provided(service).client(consumer(caller)) as Client<S>,
    listener: <S extends Service>(service: S, caller = "test") => {
      const listen = (name: string, handler: (...args: never[]) => unknown) => {
        const end = new AbortController();
        const stopListening = provided(service).listen(
          name.slice(service.id.length + 1),
          consumer(caller),
          handler,
          undefined,
          AbortSignal.any([signal, end.signal]),
        );
        return () => {
          stopListening();
          end.abort();
        };
      };
      return listen as unknown as On<readonly [S]>;
    },
    services: started,
    offer(service) {
      fakes.set(service[fake].service.id, service[fake]);
      for (const check of [...observers]) check();
    },
    withdraw({ id }) {
      fakes.delete(id);
      for (const check of [...observers]) check();
    },
    stop,
  };
}
