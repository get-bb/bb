// Runs @get-bb/plugin app entries. The bb app and the app test host both use this file.
import { createElement, type ComponentType, type ReactNode } from "react";
import type { PluginAppBuilder } from "../app-contract.js";
import type {
  AppProducts,
  ClientBinding,
  Observable,
  StreamSnapshot,
} from "../client.js";
import type {
  AppOutlet,
  AppOutletEntries,
  CollectingAppSlots,
} from "./app-slots.js";
import { coreCalls, coreParts } from "./core-parts.js";
import { plainData } from "./plain-data.js";
import { readTags, streamKeys } from "./read-tags.js";
import { remoteMethod, scoped, wireInput, type Transport } from "../service.js";
import * as targets from "../slot-contracts.js";
import { wrapAppAction } from "./app-actions.js";
import { appCalls, workspaceInApp } from "./app-calls.js";
import {
  contextKey,
  entryTags,
  envelope,
  eventChannelName,
  isBbOnly,
  isPart,
  refuseBbOnly,
  onceOf,
  remoteKey,
  localKey,
  serviceOwner,
  slotName,
  slotTarget,
  stateTag,
  valueTags,
  wireMethod,
  type GraphMember,
  type GraphService,
  type Remote,
} from "./graph-contract.js";
import type { AppRealtime } from "./legacy-realtime.js";
import type { AppWorkspace, Workspace } from "../workspace.js";
import { observed } from "./snapshot.js";

export interface GraphAppEntry {
  readonly apiVersion: "plugin.1";
  readonly runtime: "app";
  readonly inject: readonly GraphService[];
  /** Missing on an entry built before app entries had it. */
  readonly optional?: readonly GraphService[];
  readonly provides: readonly GraphService[];
  apply(ctx: object): void;
}
export function parseGraphAppEntry(value: object): GraphAppEntry {
  const entry = value as Partial<GraphAppEntry>;
  if (entry.apiVersion !== "plugin.1")
    throw new Error("This plugin needs a newer version of bb");
  if (entry.runtime !== "app")
    throw new Error(
      `Expected an app entry. Import definePlugin from "@get-bb/plugin/app".`,
    );
  if (
    !Array.isArray(entry.inject) ||
    (entry.optional !== undefined && !Array.isArray(entry.optional)) ||
    !Array.isArray(entry.provides) ||
    typeof entry.apply !== "function"
  )
    throw new Error("Invalid app plugin definition");
  return value as GraphAppEntry;
}

export interface GraphAppEnv {
  readonly pluginId: string;
  readonly builder: PluginAppBuilder;
  readonly slots: CollectingAppSlots;
  readonly transport: Transport;
  readonly client: ClientBinding;
  /** Events of one plugin. */
  realtime(pluginId: string): AppRealtime;
  /** Whether an `optional` service of a plugin can be used now. */
  available(service: GraphService): boolean;
  /** Whether the plugin was installed from elsewhere, so not with bb or from a local folder. */
  readonly published?: boolean;
  /** Whether bb uses this entry for a service that it provides. */
  serves(service: GraphService): boolean;
  /** Make a component or a hook of this plugin safe to use in another one. */
  share?(service: GraphService, name: string, value: unknown): unknown;
  /** Told about each entry for a slot of bb's own. Tests read them as they were written. */
  added?(slot: string, entry: object): void;
  /** What a test uses in place of one of bb's own services. */
  faked?(service: string): object | undefined;
}

/** Core slots, by service and member. */
const coreSlots: Readonly<Record<string, string>> = {
  "shell.navPanel": targets.navigation,
  "shell.settingsSection": targets.settingsSection,
  "shell.homepageSection": targets.homepageSection,
  "shell.tab": targets.tab,
  "shell.appOverlay": targets.appOverlay,
  "setup-guide.section": "@bb/setupGuideSection",
  "shell.command": targets.command,
  "shell.fileOpener": targets.fileOpener,
  "shell.codeFenceRenderer": targets.codeFenceRenderer,
  "shell.diffRenderer": targets.diffRenderer,
  "shell.sourceCodeRenderer": targets.sourceCodeRenderer,
  "shell.terminalRenderer": targets.terminalRenderer,
  "shell.browserToolbarAction": targets.browserToolbarAction,
  "shell.sidebarNavigation": targets.sidebarNavigation,
  "shell.sidebarFooter": targets.sidebarFooter,
  "shell.icon": targets.icon,
  "shell.providerIcon": targets.providerIcon,
  "shell.agentPresentation": targets.providerIcon,
  "shell.environmentProviderInputs": targets.environmentProviderInputs,
  "shell.machineProviderInputs": targets.machineProviderInputs,
  "threads/view.action": targets.threadAction,
  "threads/view.messageAction": targets.messageAction,
  "threads/view.rowMetadata": targets.threadRowMetadata,
  "threads/view.messageDirective": targets.messageDirective,
  "threads/view.messageMetadata": targets.messageMetadata,
  "threads/view.infoRow": targets.threadInfoRow,
  "threads/view.infoSection": targets.threadInfoSection,
  "threads/view.contextItem": targets.threadContextItem,
  "threads/view.headerRow": targets.threadHeaderRow,
  "threads/view.headerTitle": targets.threadHeaderTitle,
  "threads/view.rail": targets.threadRail,
  "threads/view.railOutline": targets.threadRailOutline,
  "threads/view.timelineRenderer": targets.timelineRenderer,
  "threads/view.list": targets.threadList,
  "composer.customization": targets.composerCustomization,
  "composer.command": targets.composerCommand,
  "composer.renderer": targets.composerRenderer,
};
const coreClients: Readonly<Record<string, keyof AppProducts>> = {
  projects: "@bb/projects",
  environments: "@bb/environments",
  hosts: "@bb/hosts",
  providers: "@bb/providers",
  workspace: "@bb/workspace",
  terminals: "@bb/terminals",
  system: "@bb/system",
  preferences: "@bb/preferences",
  composer: "@bb/composer",
  navigate: "@bb/navigate",
  "threads/view": "@bb/threadsView",
  sdk: "@bb/sdk",
};

/** The slot of a service that another plugin provides now. */
const unusedOutlet: AppOutlet<object> & AppOutletEntries = Object.assign(
  ({ children }: { children?: ReactNode }) => children ?? null,
  { useEntries: () => [] },
);

function remoteOf(
  pluginId: string,
  method: string,
  member: GraphMember,
  keyTags?: (key: string) => readonly string[],
): Remote {
  const { input, output, pack, unpack } = envelope(member);
  return {
    pluginId,
    method,
    contract: { [method]: { input, output, ...(keyTags && { keyTags }) } },
    pack,
    unpack,
  };
}

/** A component or a hook of one of bb's own services. */
export function corePart(
  service: GraphService,
  name: string,
  fake?: object,
): unknown {
  const parts: object = coreParts;
  const from = [fake, Reflect.get(parts, service.id) as unknown].find(
    (part): part is object =>
      part instanceof Object && Object.hasOwn(part, name),
  );
  return from && Reflect.get(from, name);
}
export function runPart(
  service: GraphService,
  name: string,
  value: unknown,
  args: readonly unknown[],
): unknown {
  if (!value) throw new Error(`"${service.id}.${name}" is not available`);
  return service.members[name]!.kind === "component"
    ? createElement(value as ComponentType, args[0] as object)
    : (value as (...args: readonly unknown[]) => unknown)(...args);
}

export function applyGraphApp(entry: GraphAppEntry, env: GraphAppEnv): object {
  const { pluginId, client, transport } = env;
  const { signal } = transport;
  if (env.published) refuseBbOnly([...entry.inject, ...entry.provides]);
  let collecting = true;
  const register = (target: unknown, registration: object) => {
    if (!collecting)
      throw new Error("Add to a slot during apply, not after it");
    return Reflect.apply(env.slots.register, env.slots, [target, registration]);
  };

  function coreClient(service: GraphService) {
    const slots = Object.fromEntries(
      Object.entries(service.members).flatMap(([name, { kind }]) => {
        const slot = `${service.id}.${name}`;
        const target = coreSlots[slot];
        return kind === "slot" && target !== undefined
          ? [
              [
                name,
                Object.freeze({
                  add(item: object) {
                    const added = register(
                      target,
                      slot === "shell.agentPresentation"
                        ? { ...item, providerKind: "agent" }
                        : item,
                    );
                    env.added?.(slot, item);
                    return added;
                  },
                }),
              ],
            ]
          : [];
      }),
    );
    const fake = env.faked?.(service.id);
    if (fake)
      return new Proxy(fake, {
        get: (target, key) =>
          Reflect.get(
            Object.hasOwn(slots, key) ? slots : target,
            key,
          ) as unknown,
      });
    const own: object = {
      ...(Reflect.get(coreCalls, service.id) as object | undefined),
      ...slots,
    };
    const calls = appCalls(service.id, client.products, signal);
    if (service.id === "threads")
      return Object.freeze({
        ...observed(client.threads, "thread"),
        ...calls,
      });
    if (service.id === "interactions")
      return Object.freeze({ render: register });
    const key = coreClients[service.id];
    const found = key && client.products?.[key];
    const product =
      found && service.id !== "workspace" ? observed(found) : found;
    if (calls && !key) return calls;
    if (service.id === "workspace" && calls && product)
      return workspaceInApp(product as AppWorkspace, calls as Workspace);
    if (calls)
      return Object.freeze({
        ...(product ?? {
          observe() {
            throw new Error(`"${service.id}" is not available in this app`);
          },
        }),
        ...calls,
      });
    if (key && !product)
      throw new Error(`"${service.id}" is not available in this app`);
    if (!product) {
      if (!Object.keys(own).length && !Object.hasOwn(coreParts, service.id))
        throw new Error(`"${service.id}" has nothing for an app entry`);
      return Object.freeze(own);
    }
    return Object.keys(own).length
      ? wrapAppAction(product, (inner) => Object.freeze({ ...inner, ...own }))
      : product;
  }

  function state(service: GraphService, name: string, member: GraphMember) {
    const method = wireMethod(service.id, name);
    const { input: accepts, output, arity, pack } = envelope(member);
    const owner = serviceOwner(service.id);
    const read = remoteMethod(transport, owner, method, {
      input: accepts,
      output,
    });
    const tagsOf = member.keyTags && entryTags(service, name);
    const remote = remoteOf(owner, method, member, tagsOf);
    const follow = (...args: unknown[]) => {
      const input = wireInput(pack(args), method);
      const schema = {
        input: accepts,
        output,
        // The provider can refresh every value under an id at once.
        tags: (packed: unknown, value: unknown) => [
          "stream:" + method,
          ...(arity > 1 ? readTags(method, {}, { id: args[0] }) : []),
          ...valueTags(member, packed, value).map((tag) =>
            stateTag(service.id, tag),
          ),
          ...(tagsOf ? streamKeys(input).flatMap((key) => tagsOf(key)) : []),
        ],
      };
      let source: Observable<StreamSnapshot<unknown>> | undefined;
      const observe = () =>
        (source ??= client.observe({
          pluginId: owner,
          method,
          input,
          schema,
          remember: true,
          ...(tagsOf ? { keyed: true } : {}),
        }));
      return {
        [remoteKey]: { ...remote, input, ...(tagsOf ? { keyed: true } : {}) },
        key: method + ":" + JSON.stringify(input),
        getSnapshot: () => observe().getSnapshot(),
        subscribe: (listener: () => void) => observe().subscribe(listener),
        then: (
          resolve?: (value: unknown) => unknown,
          reject?: (error: unknown) => unknown,
        ) => read(input).then(resolve, reject),
      };
    };
    return Object.assign(follow, { [remoteKey]: remote });
  }

  function call(service: GraphService, name: string, member: GraphMember) {
    const { input, output, arity, pack } = envelope(member);
    const method = wireMethod(service.id, name);
    const owner = serviceOwner(service.id);
    if (service.on !== "host") {
      const invoke = remoteMethod(
        transport,
        owner,
        method,
        { input, output },
        () => !collecting,
      );
      return Object.assign(
        async (...args: unknown[]) => {
          const result = await invoke(
            pack(args),
            args[arity] as { signal?: AbortSignal } | undefined,
          );
          return member.output ? result : undefined;
        },
        { [remoteKey]: remoteOf(owner, method, member) },
      );
    }
    return async (hostId: unknown, ...args: unknown[]) => {
      if (typeof hostId !== "string" || !hostId)
        throw new TypeError(`${service.id}.${name} needs a machine id first`);
      const checked = await input["~standard"].validate(
        wireInput(pack(args), method),
      );
      if (checked.issues)
        throw new TypeError(
          `${service.id}.${name}: ${checked.issues.map(({ message }) => message).join("; ")}`,
        );
      const result = await transport.call(
        owner,
        method,
        { hostId, input: wireInput(pack(args), method) },
        scoped(signal, args[arity] as { signal?: AbortSignal } | undefined),
      );
      return member.output ? result : undefined;
    };
  }

  function pluginClient(service: GraphService) {
    const members: Record<string, unknown> = {};
    for (const [name, member] of Object.entries(service.members)) {
      if (member.kind === "slot")
        members[name] = Object.freeze({
          add: (item: { id?: unknown; title?: unknown; data?: unknown }) => {
            if (
              member.replaceable &&
              (typeof item.title !== "string" || !item.title.trim())
            )
              throw new Error(
                `"${service.id}.${name}" needs a title to show in Settings`,
              );
            const target = slotTarget(service, name);
            if (!member.carriesData) return register(target, item);
            const label = `"${service.id}.${name}" entry "${String(item.id)}"`;
            register(target, { ...item, data: plainData(label, item.data) });
          },
        });
      else if (member.kind === "state")
        members[name] = state(service, name, member);
      else if (member.kind === "method")
        members[name] = call(service, name, member);
      else if (member.kind === "local" && service.on === "app") {
        const store = client.service<Record<string, unknown>>({
          key: localKey(service),
        });
        Object.defineProperty(members, name, {
          enumerable: true,
          get() {
            const model = store.getSnapshot();
            if (!model) throw new Error(`"${service.id}" is not available`);
            return model[name];
          },
        });
      }
    }
    return Object.freeze(members);
  }

  const events = new Map<string, { service: GraphService; member: string }>();
  const clients: Record<string, object> = {};
  const bind = (service: GraphService) => {
    clients[contextKey(service.id)] = service.core
      ? coreClient(service)
      : pluginClient(service);
  };
  const optional = entry.optional ?? [];
  const usable = (service: GraphService) =>
    !(env.published && isBbOnly(service)) &&
    (service.core === true || env.available(service));
  for (const service of [...entry.inject, ...optional.filter(usable)]) {
    bind(service);
    if (!service.core)
      for (const [name, { kind }] of Object.entries(service.members))
        if (kind === "event")
          events.set(`${service.id}/${name}`, { service, member: name });
  }

  const outlets = new Map<string, AppOutlet<object> & AppOutletEntries>();
  const locals = new Map<string, GraphService>();
  for (const service of entry.provides) {
    const serves = env.serves(service);
    for (const [name, { kind, replaceable }] of Object.entries(
      service.members,
    )) {
      if (kind === "slot")
        outlets.set(
          `${service.id}.${name}`,
          serves
            ? env.slots.declare(slotName(service, name), {
                mode: "list",
                owner: serviceOwner(service.id),
                replaceable,
              })
            : unusedOutlet,
        );
      else locals.set(service.id, service);
    }
    clients[contextKey(service.id)] ??= pluginClient(service);
  }

  let effects = 0;
  const provided = new Set<string>();
  const own = new Set(entry.inject.map(({ id }) => contextKey(id)));
  function on(
    name: string,
    listener: (payload: unknown) => void,
    options?: { signal?: AbortSignal },
  ) {
    const event = events.get(name);
    const payload = event?.service.members[event.member]?.payload;
    if (!event || !payload)
      throw new Error(
        entry.inject.some(({ id }) => name.startsWith(`${id}/`))
          ? `Cannot listen to "${name}" in an app entry. It gets the events of plugins. For a value of bb, use useObserve.`
          : `Cannot listen to "${name}". Add the service that declares it to inject.`,
      );
    return env.realtime(serviceOwner(event.service.id)).on(
      {
        name: eventChannelName(event.service.id, event.member),
        schema: payload,
      },
      listener,
      options,
    );
  }
  const ctx = {
    ...Object.fromEntries(
      Object.entries(clients).filter(([key]) => own.has(key)),
    ),
    pluginId,
    signal,
    log: console,
    on,
    once: onceOf(on as Parameters<typeof onceOf>[0]),
    provide(service: GraphService, implementation: object) {
      if (!collecting)
        throw new Error(`"${service.id}" must be provided during apply`);
      const known = entry.provides.find(({ id }) => id === service.id);
      if (!known)
        throw new Error(
          `Cannot provide "${service.id}". Add it to this entry's provides.`,
        );
      if (provided.has(service.id))
        throw new Error(`"${service.id}" is already provided`);
      const shared: PropertyDescriptorMap = {};
      for (const [name, member] of Object.entries(known.members)) {
        if (member.kind === "slot") continue;
        const value: unknown = Reflect.get(implementation, name);
        if (value === undefined)
          throw new TypeError(`"${service.id}.${name}" is not implemented`);
        if (isPart(member) && env.share)
          shared[name] = { value: env.share(known, name, value) };
      }
      if (locals.has(known.id) && env.serves(known))
        client.provideFor(
          serviceOwner(known.id),
          { key: localKey(known) },
          Object.create(implementation, shared) as object,
        );
      provided.add(service.id);
      return clients[contextKey(service.id)];
    },
    inject(
      services: readonly GraphService[],
      setup: (child: object) => unknown,
    ) {
      if (!collecting) throw new Error("ctx.inject must run during apply");
      const unlisted = services.find(
        ({ id }) => !optional.some((service) => service.id === id),
      );
      if (unlisted)
        throw new Error(
          `Cannot follow "${unlisted.id}". Add it to this entry's optional.`,
        );
      if (!services.every(usable)) return;
      const cleanup = setup(
        Object.freeze({
          ...Object.fromEntries(
            services.map(({ id }) => {
              const key = contextKey(id);
              return [key, clients[key]];
            }),
          ),
          signal,
          on: ctx.on,
          once: ctx.once,
          effect: ctx.effect,
        }),
      );
      if (cleanup instanceof Promise) {
        void cleanup.catch(() => {});
        throw new TypeError("The setup of ctx.inject must be synchronous");
      }
      if (typeof cleanup === "function")
        signal.addEventListener("abort", () => void cleanup(), { once: true });
    },
    effect(start: () => (() => void | Promise<void>) | void) {
      if (!collecting) throw new Error("ctx.effect must run during apply");
      env.builder.contentScripts.register({
        id: `effect-${++effects}`,
        mount: () => {
          const cleanup: unknown = start();
          if (cleanup instanceof Promise) {
            void cleanup.catch(() => {});
            throw new TypeError(
              "ctx.effect must return its cleanup right away, not a promise",
            );
          }
          return typeof cleanup === "function"
            ? (cleanup as () => void)
            : () => {};
        },
      });
    },
  };
  try {
    const result: unknown = entry.apply(
      new Proxy(Object.freeze(ctx), {
        get(target, key) {
          if (typeof key === "string" && !(key in target) && key !== "then")
            throw new Error(
              `ctx.${key} is not available. Add its contract to inject.`,
            );
          return Reflect.get(target, key);
        },
      }),
    );
    if (result instanceof Promise) {
      void result.catch(() => {});
      throw new TypeError("An app entry's apply must be synchronous");
    }
  } finally {
    collecting = false;
  }
  for (const id of locals.keys())
    if (!provided.has(id))
      throw new Error(
        `"${id}" is listed in provides, but apply never provided it`,
      );

  function outletOf(service: GraphService, slot: string) {
    const outlet = outlets.get(`${service.id}.${slot}`);
    if (!outlet)
      throw new Error(
        `This entry does not provide the slot "${service.id}.${slot}"`,
      );
    return outlet;
  }
  function Outlet(input: {
    service: GraphService;
    slot: string;
    props: object;
    only?: string;
    children?: ReactNode;
  }) {
    return createElement(
      outletOf(input.service, input.slot) as ComponentType<{
        input: object;
        only?: string;
        children?: ReactNode;
      }>,
      { input: input.props, only: input.only },
      input.children,
    );
  }
  function requireClient(service: GraphService) {
    if (Object.hasOwn(clients, contextKey(service.id))) return;
    throw new Error(
      optional.some(({ id }) => id === service.id)
        ? `"${service.id}" is not available. Use it only in what ctx.inject adds.`
        : `"${service.id}" is not available here. Add it to this app entry's inject.`,
    );
  }
  function partOf(service: GraphService, name: string): unknown {
    if (service.core) return corePart(service, name, env.faked?.(service.id));
    const model = client
      .service<object>({ key: localKey(service) })
      .getSnapshot();
    return model && Reflect.get(model, name);
  }
  return {
    ...clients,
    usePart(service: GraphService, name: string, args: readonly unknown[]) {
      requireClient(service);
      return runPart(service, name, partOf(service, name), args);
    },
    Outlet,
    useSlotEntries: (service: GraphService, slot: string) =>
      outletOf(service, slot).useEntries(),
    on: ctx.on,
    // Called as a method: the app replaces some clients for the surface that a
    // component is drawn on, and `this` is that replaced copy.
    service(this: Record<string, unknown>, service: GraphService) {
      requireClient(service);
      return this[contextKey(service.id)];
    },
    optionalService(this: Record<string, unknown>, service: GraphService) {
      if (!optional.some(({ id }) => id === service.id))
        throw new Error(
          `"${service.id}" is not optional here. Add it to this app entry's optional.`,
        );
      const key = contextKey(service.id);
      return Object.hasOwn(clients, key) ? this[key] : undefined;
    },
  };
}
