import { createRemote, type Remote } from "./remote.js";
export {
  defineAppPlugin,
  type AppContext,
  type AppOutlet,
} from "./next-app.js";
export { defineRemote, type Remote } from "./remote.js";
export {
  defineHostPlugin,
  type HostContext,
  type HostCall,
  type HostHandlers,
  type HostWorkerLease,
} from "./next-host.js";
import type {
  BbPluginApi,
  PluginSettingDescriptor,
  PluginSettingsHandle,
  PluginThreadEventHandler,
  PluginThreadEventName,
} from "@get-bb/plugin-sdk";

/** Providers augment this interface in a type-only public module. Keys are plugin-id:name. */
export interface Services {}

type ServiceKey = keyof Services & `${string}:${string}`;
type Imports = Readonly<Record<string, ServiceKey>>;
type Cleanup = () => void | Promise<void>;

/** Local services are records of asynchronous methods, never the provider's bound API. */
type Methods<T> = { [K in keyof T]: (...args: never[]) => Promise<unknown> };

type PlainName<K> = K extends `experimental_${infer Name}` ? Name : K;
type Plain<T> = { [K in keyof T as PlainName<K>]: T[K] };
type Renamed<K extends string> = {
  [P in Extract<K, `experimental_${string}`> as PlainName<P>]: P;
};

const events: Renamed<PluginThreadEventName> = {
  "environment.removed": "experimental_environment.removed",
  "thread.events": "experimental_thread.events",
  "thread.parentChanged": "experimental_thread.parentChanged",
  "thread.read": "experimental_thread.read",
  "terminal.input": "experimental_terminal.input",
  "host.deleted": "experimental_host.deleted",
  "thread.settled": "experimental_thread.settled",
};
type EventName = PlainName<PluginThreadEventName>;
type LegacyEvent<E extends EventName> = E extends keyof typeof events
  ? (typeof events)[E]
  : E;

function legacyEvent<E extends EventName>(event: E): LegacyEvent<E> {
  return (
    event in events ? events[event as keyof typeof events] : event
  ) as LegacyEvent<E>;
}

type DescriptorKeys<T> = T extends unknown ? keyof T : never;
const fields: Renamed<DescriptorKeys<PluginSettingDescriptor>> = {
  multiline: "experimental_multiline",
  schema: "experimental_schema",
  optionLabels: "experimental_optionLabels",
};
type Descriptors = Record<string, Plain<PluginSettingDescriptor>>;

function defineSettings<D extends Descriptors>(
  bb: BbPluginApi,
  descriptors: D,
): Plain<PluginSettingsHandle<D>> {
  const translated = Object.fromEntries(
    Object.entries(descriptors).map(([key, descriptor]) => [
      key,
      Object.fromEntries(
        Object.entries(descriptor).map(([name, value]) => [
          Object.hasOwn(fields, name)
            ? fields[name as keyof typeof fields]
            : name,
          value,
        ]),
      ),
    ]),
  );
  const handle = bb.settings.define(translated as D);
  return {
    get: () => handle.get(),
    set: (values) => handle.experimental_set(values),
    onChange: (listen) => handle.onChange(listen),
  };
}

export interface Context {
  readonly signal: AbortSignal;
  readonly remote: Remote;
  readonly logger: BbPluginApi["log"];
  readonly settings: {
    define<D extends Descriptors>(
      descriptors: D,
    ): Plain<PluginSettingsHandle<D>>;
  };
  readonly storage: Plain<BbPluginApi["storage"]>;
  /** Entry-only escape hatch for APIs not yet migrated. */
  readonly legacy: BbPluginApi;
  on<E extends EventName>(
    event: E,
    handler: PluginThreadEventHandler<LegacyEvent<E>>,
  ): void;
  /** Synchronous setup; return cleanup for failed activation, replacement, disable or shutdown. */
  effect(setup: () => Cleanup): void;
  provide<K extends ServiceKey>(
    key: K,
    methods: Services[K] & Methods<Services[K]>,
  ): void;
  /** Look up an optional service at point of use, not once at activation. */
  get<K extends ServiceKey>(key: K): Services[K] | undefined;
}

interface Binding {
  signal: AbortSignal;
  get(key: string): unknown;
  provide(key: string, methods: object): void;
}

interface Definition {
  readonly apiVersion: "context-preview.1";
  readonly inject: Imports;
  apply(bb: BbPluginApi, binding: Binding): void | Promise<void>;
}

type Injected<I extends Imports> = {
  readonly [K in keyof I]: Services[I[K]];
};

/** Opt a server entry into the context preview. Required services are bound by alias. */
export function definePlugin<const I extends Imports = {}>(options: {
  inject?: I;
  apply(ctx: Context & Injected<I>): void | Promise<void>;
}): Definition {
  const inject = Object.freeze({ ...options.inject });
  return Object.freeze({
    apiVersion: "context-preview.1",
    inject,
    apply(bb: BbPluginApi, binding: Binding) {
      const { signal } = binding;
      function assertLive() {
        signal.throwIfAborted();
      }
      const ctx: Context = {
        signal,
        logger: bb.log,
        remote: createRemote(bb, signal),
        storage: {
          kv: bb.storage.kv,
          database: () => bb.storage.database(),
          migrate: (db, statements) => bb.storage.migrate(db, statements),
          directory: () => bb.storage.experimental_directory(),
        },
        settings: { define: (descriptors) => defineSettings(bb, descriptors) },
        legacy: bb,
        on(event, handler) {
          assertLive();
          bb.events.on(legacyEvent(event), handler);
        },
        effect(setup) {
          assertLive();
          const cleanup = setup();
          if (typeof cleanup !== "function")
            throw new TypeError("effect must return a cleanup function");
          bb.onDispose(cleanup);
        },
        provide(key, methods) {
          assertLive();
          binding.provide(key, methods);
        },
        get<K extends ServiceKey>(key: K) {
          assertLive();
          return binding.get(key) as Services[K] | undefined;
        },
      };
      for (const [alias, key] of Object.entries(inject)) {
        if (alias in ctx) throw new Error("Reserved Context alias: " + alias);
        const value = binding.get(key);
        if (value === undefined) throw new Error("Missing service: " + key);
        Object.defineProperty(ctx, alias, { value, enumerable: true });
      }
      return options.apply(ctx as Context & Injected<I>);
    },
  });
}

/** Run with createFakePluginHost; supply test doubles for required or optional services. */
export function testFactory(
  entry: Definition,
  services: Partial<Services> = {},
) {
  return async (bb: BbPluginApi) => {
    const controller = new AbortController();
    bb.onDispose(() => controller.abort());
    const provided = new Map<string, object>();
    await entry.apply(bb, {
      signal: controller.signal,
      get: (key) => provided.get(key) ?? services[key as ServiceKey],
      provide: (key, value) => {
        if (provided.has(key)) throw new Error("Duplicate service: " + key);
        provided.set(key, value);
      },
    });
  };
}
