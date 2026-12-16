import { ServiceDemand, type Producer } from "./service-demand.js";
import type { PluginServiceContract } from "@bb/domain/plugin-service-contract";
import {
  serviceIncompatibility,
  type ServiceEntry,
  type ServiceChoice,
} from "./service-contracts.js";
import {
  planServices,
  serviceTransition,
  type ServicePlan,
} from "./service-plan.js";

import { createOutlet, type OutletStore } from "./service-outlet.js";

interface Identity {
  readonly pluginId: string;
  readonly signal: AbortSignal;
}

export type ServiceCaller = (
  | Identity
  | {
      readonly userId: string;
      readonly pluginId?: never;
      readonly signal: AbortSignal;
    }
) & {
  readonly committed: boolean;
};

export interface AppBinding {
  readonly contract: PluginServiceContract;
  readonly providerId: string;
  readonly signal: AbortSignal;
  call(
    name: string,
    kind: "method" | "state",
    args: readonly unknown[],
    signal: AbortSignal,
  ): Promise<unknown>;
  readonly producers: string[];
  watch(
    name: string,
    receive: (value: unknown) => void,
    args?: readonly unknown[],
  ): () => void;
}

interface UserCall {
  contractId: string;
  member: string;
  providerId?: string;
  id?: string;
  input?: unknown;
}

type Method = (...args: unknown[]) => unknown;
export type ServiceMethods = Readonly<
  Record<string, (caller: ServiceCaller, ...args: unknown[]) => unknown>
>;
type Client = Readonly<Record<string, Method>>;
type Cleanup = () => void | Promise<void>;
type Start = () => Cleanup | void;
type Channel = "event" | "hook" | "state";
type Listener = (value: unknown) => unknown;
interface Subscription {
  keyed?: { key: string; owner: AbortSignal };
  id: string;
  name: string;
  pluginId: string;
  active(): boolean;
  signal: AbortSignal;
  fn: Listener;
}
type LogLevel = "debug" | "info" | "warn" | "error";
interface Reader extends Identity {
  on(
    id: string,
    name: string,
    fn: Listener,
    args?: readonly unknown[],
  ): () => void;
  log(level: LogLevel, message: string): void;
  contribute(
    id: string,
    name: string,
    key: string,
    component: unknown,
    options?: unknown,
  ): void;
  get(id: string, cancellation?: AbortSignal): Client;
}
export interface ServiceActivation extends Reader {
  outlet(id: string, name: string): OutletStore;
  listeners(
    id: string,
    name: string,
    kind: Channel,
    key?: string,
  ): ReadonlyArray<
    ((value: unknown) => Promise<unknown>) & {
      readonly pluginId: string;
      detached(): boolean;
    }
  >;
  setting(key: string): unknown;
  onSettingsChange(fn: ChangeListener): () => void;
  provide(id: string, methods: ServiceMethods): void;
  produce(id: string, name: string, handler: Producer): void;
  effect(start: Start): void;
  follow(
    ids: readonly string[],
    start: (child: Reader) => Cleanup | void,
  ): void;
}

type Values = Readonly<Record<string, string | number | boolean | undefined>>;
interface ServiceSettings {
  readonly values: Values;
  readonly required?: string;
  stage(patch: Record<string, unknown>): {
    next: ServiceSettings;
    changed: boolean;
    restart: boolean;
    commit(): void;
  };
}
type ChangeListener = (next: Values, previous: Values) => void;
interface ServiceInstance {
  run(apply: () => Promise<void>): Promise<void>;
  log(level: LogLevel, message: string): void;
  invoke<T>(run: () => T): T;
  quiesce?(): undefined;
  withdraw(): void;
  activate(): void;
  beforeCommit?(): void;
  publish(): void | (() => void);
  discard(): Promise<void>;
  retire(): Promise<void>;
}

export interface ServiceSource extends ServiceEntry {
  configuration?: ServiceSettings;
  hookKey?(id: string, name: string, args?: readonly unknown[]): string;
  contributionKeys?(
    id: string,
    name: string,
    key: string,
    options: unknown,
  ): readonly string[];
  validateContribution?(
    id: string,
    name: string,
    key: string,
    options: unknown,
    caller: ServiceCaller,
  ): unknown;
  create?(signal: AbortSignal): ServiceInstance;
  watch?(
    pluginId: string,
    id: string,
    name: string,
    kind: "event" | "state",
    receive: (value: unknown) => void,
    args?: readonly unknown[],
  ): () => void;
  exclusive?: boolean;
  apply(scope: ServiceActivation): void | Promise<void>;
}

interface Child {
  controller: AbortController;
  owners: Generation[];
  cleanup?: Cleanup;
}
interface Follower {
  ids: string[];
  start: (child: Reader) => Cleanup | void;
  child?: Child;
}
interface Generation {
  demand: ServiceDemand;
  instance?: ServiceInstance;
  source: ServiceSource;
  controller: AbortController;
  contributions: Set<string>;
  outlets: Map<string, ReturnType<typeof createOutlet>>;
  services: Map<string, ServiceMethods>;
  changes: Set<ChangeListener>;
  subscriptions: Set<Subscription>;
  effects: Start[];
  followers: Follower[];
  cleanups: Cleanup[];
  draft?: View;
}
interface View {
  plan: ServicePlan;
  mounts: Map<string, Generation>;
}

function subscribe(
  owner: Generation,
  subscription: Subscription,
  release?: () => void,
) {
  const { signal } = subscription;
  const remove = () => {
    if (!owner.subscriptions.delete(subscription)) return;
    release?.();
    signal.removeEventListener("abort", remove);
  };
  owner.subscriptions.add(subscription);
  signal.addEventListener("abort", remove, { once: true });
  return remove;
}

function invoke<T>(mount: Generation, run: () => T): T {
  return mount.instance ? mount.instance.invoke(run) : run();
}

function selected(plan: ServicePlan, id: string) {
  const choice = plan.selections.get(id);
  return choice?.status === "selected" ? choice.providerId : undefined;
}

function ownerOf(view: View, id: string) {
  const owner = selected(view.plan, id);
  return owner === undefined ? undefined : view.mounts.get(owner);
}

function register(mount: Generation, id: string, methods: ServiceMethods) {
  const contract = mount.source.manifest.provides.find(
    (service) => service.id === id,
  );
  if (!contract) throw Error(`Undeclared provision: ${id}`);
  if (mount.services.has(id)) throw Error(`Duplicate provision: ${id}`);
  const names = Object.entries(contract.members)
    .filter(
      ([, member]) =>
        member.kind === "method" ||
        member.kind === "state" ||
        member.kind === "local",
    )
    .map(([name]) => name);
  const implementation = Object.freeze({ ...methods });
  if (
    Object.keys(implementation).length !== names.length ||
    names.some(
      (name) =>
        !Object.hasOwn(implementation, name) ||
        typeof implementation[name] !== "function",
    )
  )
    throw Error(`Invalid implementation for ${id}`);
  mount.services.set(id, implementation);
}

export function serviceGroups(entries: readonly ServiceSource[]) {
  const provided = new Set(
    entries.flatMap(({ manifest }) =>
      manifest.provides.map((service) => service.id),
    ),
  );
  const byContract = new Map<string, ServiceSource[]>();
  function contracts({ manifest }: ServiceSource) {
    return [
      ...manifest.provides,
      ...manifest.inject
        .map((request) => request.contract)
        .filter((contract) => provided.has(contract.id)),
    ];
  }
  for (const entry of entries)
    for (const { id } of contracts(entry)) {
      const group = byContract.get(id) ?? [];
      group.push(entry);
      byContract.set(id, group);
    }
  const remaining = new Set(entries);
  const groups: ServiceSource[][] = [];
  for (const entry of remaining) {
    const group = [entry];
    remaining.delete(entry);
    for (const member of group) {
      for (const { id } of contracts(member)) {
        for (const neighbor of byContract.get(id) ?? [])
          if (remaining.delete(neighbor)) group.push(neighbor);
        byContract.delete(id);
      }
    }
    groups.push(group);
  }
  return groups;
}

export class ServiceGraph {
  private queued: Promise<unknown> = Promise.resolve();
  private serialize<T>(start: () => Promise<T>) {
    const next = this.queued.then(start, start);
    this.queued = next;
    return next;
  }
  private sources = new Map<string, ServiceSource>();
  private live: View = { plan: planServices([]), mounts: new Map() };
  private chosen = new Map<string, string>();

  constructor(
    private readonly report: (pluginId: string, error: unknown) => void,
    private readonly persistence?: {
      settings?(entry: ServiceEntry): ServiceSettings | undefined;
      read(): ReadonlyMap<string, string>;
      write(id: string, pluginId: string): void;
    },
  ) {}

  get plan() {
    return this.live.plan;
  }

  has(id: string) {
    return this.sources.has(id);
  }

  ids() {
    return this.sources.keys();
  }

  bindApp(
    entry: ServiceEntry,
    id: string,
    lifetime: AbortSignal,
  ): AppBinding | undefined {
    lifetime.throwIfAborted();
    const request = [...entry.manifest.inject, ...entry.manifest.optional].find(
      (item) => item.contract.id === id,
    );
    if (request?.contract.runtime !== "server")
      throw Error("Undeclared server requirement: " + id);
    const owner = ownerOf(this.live, id);
    if (!owner) return;
    const offered = owner.source.manifest.provides.find(
      (service) => service.id === id,
    );
    if (!offered || serviceIncompatibility(request, offered)) return;
    const { pluginId } = entry;
    const members = structuredClone(request.contract.members);
    const signal = AbortSignal.any([lifetime, owner.controller.signal]);
    const active = () => !signal.aborted && ownerOf(this.live, id) === owner;
    function check(name: string, kind: "method" | "state" | "event") {
      signal.throwIfAborted();
      if (!active()) throw Error("Stale app binding: " + id);
      if (!Object.hasOwn(members, name) || members[name].kind !== kind)
        throw Error("Invalid app " + kind + ": " + id + "/" + name);
    }
    return {
      providerId: owner.source.pluginId,
      contract: structuredClone(offered),
      producers: Object.keys(members).filter((name) =>
        owner.demand.has(id, name),
      ),
      signal,
      async call(name, kind, args, cancellation) {
        if (kind !== "method" && kind !== "state")
          throw Error("Expected a method or state");
        check(name, kind);
        const callSignal = AbortSignal.any([signal, cancellation]);
        callSignal.throwIfAborted();
        const fn = owner.services.get(id)?.[name];
        if (!fn) throw Error("No implementation for " + id + "/" + name);
        const caller = Object.freeze({
          pluginId,
          signal: callSignal,
          committed: true,
        });
        try {
          return await invoke(owner, () => fn(caller, ...args));
        } finally {
          callSignal.throwIfAborted();
          check(name, kind);
        }
      },
      watch(name, receive, args) {
        const kind = members[name]?.kind;
        if (kind !== "state" && kind !== "event")
          throw Error("Expected state or event");
        check(name, kind);
        if (kind === "event" && owner.source.watch) {
          let closed = false;
          const off = owner.source.watch(
            pluginId,
            id,
            name,
            kind,
            (value) => {
              queueMicrotask(() => {
                if (active() && !closed) receive(value);
              });
            },
            args,
          );
          const remove = () => {
            if (closed) return;
            closed = true;
            signal.removeEventListener("abort", remove);
            off();
          };
          if (signal.aborted) remove();
          else signal.addEventListener("abort", remove, { once: true });
          return remove;
        }
        return subscribe(
          owner,
          {
            id,
            name,
            pluginId,
            signal,
            active,
            fn: receive,
          },
          args === undefined ? undefined : owner.demand.acquire(id, name, args),
        );
      },
    };
  }

  async callUser(
    request: UserCall,
    userId: string,
    signal: AbortSignal,
  ): Promise<unknown> {
    const { contractId: id, member: name } = request;
    const owner = ownerOf(this.live, id);
    const contract = owner?.source.manifest.provides.find(
      (service) => service.id === id,
    );
    const member = contract?.members[name];
    const method = owner?.services.get(id)?.[name];
    if (
      !owner ||
      !method ||
      !member?.user ||
      !["method", "state"].includes(member.kind) ||
      contract?.runtime !== "server"
    )
      throw Error("No user operation: " + id + "/" + name);
    if (
      request.providerId !== undefined &&
      request.providerId !== owner.source.pluginId
    )
      throw Error("Service provider changed: " + id);
    if (
      (request.id !== undefined) !== Object.hasOwn(member.schema, "id") ||
      (request.input !== undefined) !== Object.hasOwn(member.schema, "input")
    )
      throw Error("Unexpected arguments for " + id + "/" + name);
    const args: unknown[] = [];
    if (request.id !== undefined) args.push(request.id);
    if (request.input !== undefined) args.push(request.input);
    const caller = Object.freeze({
      userId,
      committed: true,
      signal: AbortSignal.any([signal, owner.controller.signal]),
    });
    caller.signal.throwIfAborted();
    try {
      return await invoke(owner, () => method(caller, ...args));
    } finally {
      caller.signal.throwIfAborted();
      if (ownerOf(this.live, id) !== owner) throw Error("Stale service: " + id);
    }
  }

  describe(id: string) {
    const source = this.sources.get(id);
    if (!source) return;
    const requires = source.manifest.inject
      .map((item) => item.contract.id)
      .sort();
    const active = this.plan.active.has(id);
    const waitingReason = this.pending(id);
    const restartSettings = Object.entries(source.manifest.settings ?? {})
      .filter(([, field]) => field.restart)
      .map(([name]) => name)
      .sort();
    const offers = source.manifest.provides.map(
      ({ id: key, version, members }) => {
        const current = active && selected(this.plan, key) === id;
        const calls = current
          ? Object.entries(members).flatMap(([name, member]) =>
              member.user &&
              (member.kind === "method" || member.kind === "state")
                ? [
                    {
                      name,
                      kind: member.kind,
                      id: Object.hasOwn(member.schema, "id"),
                      input: Object.hasOwn(member.schema, "input"),
                    },
                  ]
                : [],
            )
          : [];
        return {
          id: key,
          version,
          selected: current,
          ...(calls.length ? { calls } : {}),
        };
      },
    );
    return {
      ...(waitingReason ? { waitingReason } : {}),
      ...(restartSettings.length ? { restartSettings } : {}),
      ...(offers.length ? { offers } : {}),
      state: active ? ("active" as const) : ("waiting" as const),
      requires,
      provides: offers
        .filter((offer) => offer.selected)
        .map((offer) => offer.id)
        .sort(),
      missing: requires.filter((key) => !ownerOf(this.live, key)),
    };
  }

  pending(id: string) {
    const source = this.sources.get(id);
    if (!source || this.plan.active.has(id)) return;
    const problem = this.plan.waiting.get(id);
    if (problem) return problem;
    for (const contract of source.manifest.provides) {
      const choice = this.plan.selections.get(contract.id);
      if (choice?.status === "waiting") return choice.reason;
    }
    return "Standby service provider";
  }

  install(...entries: ServiceSource[]) {
    return this.serialize(async () => {
      const sources = new Map(this.sources);
      const changed = new Set<string>();
      for (const entry of entries) {
        if (changed.has(entry.pluginId))
          throw Error(`Duplicate installed entry: ${entry.pluginId}`);
        const configuration = this.persistence?.settings?.(entry);
        if (
          entry.manifest.settings &&
          Object.keys(entry.manifest.settings).length &&
          !configuration
        )
          throw Error("Service settings store is unavailable");
        sources.set(
          entry.pluginId,
          configuration ? { ...entry, configuration } : entry,
        );
        changed.add(entry.pluginId);
      }
      const chosen =
        this.sources.size === 0
          ? new Map(this.persistence?.read())
          : this.chosen;
      await this.change(sources, chosen, {
        kind: "install",
        reload: changed,
      });
    });
  }

  settings(id: string) {
    return this.sources.get(id)?.configuration;
  }

  configure(id: string, patch: Record<string, unknown>) {
    return this.serialize(async () => {
      const source = this.sources.get(id);
      const previous = source?.configuration;
      if (!source || !previous)
        throw Error("Service settings are unavailable: " + id);
      const { next, restart, changed, commit } = previous.stage(patch);
      const mount = this.live.mounts.get(id);
      if (changed && (restart || !mount)) {
        const sources = new Map(this.sources).set(id, {
          ...source,
          configuration: next,
        });
        await this.change(sources, this.chosen, {
          kind: "install",
          reload: new Set([id]),
          commit,
        });
      } else {
        commit();
        source.configuration = next;
        if (changed && mount)
          for (const fn of [...mount.changes])
            void this.cleanup(mount, () =>
              invoke(mount, () => fn(next.values, previous.values)),
            );
      }
      return changed;
    });
  }

  select(id: string, pluginId: string) {
    return this.serialize(async () => {
      const chosen = new Map(this.chosen).set(id, pluginId);
      await this.change(this.sources, chosen, { kind: "select", id });
    });
  }

  remove(...pluginIds: string[]) {
    return this.serialize(async () => {
      const sources = new Map(this.sources);
      const removed = new Set(pluginIds);
      for (const pluginId of removed) sources.delete(pluginId);
      const chosen = new Map(this.chosen);
      for (const [id, choice] of this.plan.selections)
        if (choice.status === "selected" && removed.has(choice.providerId))
          chosen.set(id, choice.providerId);
      await this.change(sources, chosen, { kind: "withdraw" });
    });
  }

  stop() {
    return this.serialize(() =>
      this.change(new Map(), new Map(), {
        kind: "withdraw",
      }),
    );
  }

  private async change(
    sources: Map<string, ServiceSource>,
    chosen: Map<string, string>,
    action:
      | { kind: "withdraw" }
      | { kind: "select"; id: string }
      | { kind: "install"; reload: ReadonlySet<string>; commit?: () => void },
  ) {
    const choices = new Map<string, ServiceChoice>();
    for (const [id, choice] of this.plan.selections)
      if (choice.status === "selected" && sources.has(choice.providerId))
        choices.set(id, { selected: choice.providerId });
    for (const [id, selected] of chosen) choices.set(id, { selected });
    const plan = planServices([...sources.values()], choices);
    if (action.kind === "select") {
      const switching = action.id;
      const resolution = plan.selections.get(switching);
      if (resolution?.status === "waiting") throw Error(resolution.reason);
      if (!resolution) throw Error(`Missing service: ${switching}`);
      if (!plan.active.has(resolution.providerId))
        throw Error(plan.waiting.get(resolution.providerId));
    }
    if (action.kind !== "withdraw") {
      for (const [id, reason] of plan.waiting)
        if (this.plan.active.has(id)) throw Error(`${id}: ${reason}`);
      for (const [id, resolution] of plan.selections)
        if (resolution.status === "waiting" && ownerOf(this.live, id))
          throw Error(resolution.reason);
    }
    const { prepare, retire } = serviceTransition(
      this.plan,
      plan,
      action.kind === "install" ? action.reload : [],
    );
    const prior = this.live;
    if (
      prepare.length &&
      retire.length &&
      (prepare.some((id) => sources.get(id)?.exclusive) ||
        retire.some((id) => this.sources.get(id)?.exclusive))
    )
      throw Error("Exclusive service replacement requires restart");

    const draft: View = { plan, mounts: new Map(prior.mounts) };
    for (const id of retire) draft.mounts.delete(id);
    const staged: Generation[] = [];
    try {
      for (const id of prepare) {
        const source = sources.get(id)!;
        const mount: Generation = {
          source,
          controller: new AbortController(),
          contributions: new Set(),
          outlets: new Map(),
          demand: new ServiceDemand(
            (work) => invoke(mount, work),
            (error) => this.report(id, error),
          ),
          services: new Map(),
          changes: new Set(),
          subscriptions: new Set(),
          effects: [],
          followers: [],
          cleanups: [],
          draft,
        };
        staged.push(mount);
        draft.mounts.set(id, mount);
        mount.instance = source.create?.(mount.controller.signal);
        if (mount.instance) await mount.instance.run(() => this.apply(mount));
        else await this.apply(mount);
      }
      for (const mount of staged) mount.instance?.beforeCommit?.();
      if (action.kind === "install") action.commit?.();
      if (action.kind === "select")
        this.persistence?.write(action.id, chosen.get(action.id)!);
    } catch (error) {
      for (const mount of staged.reverse()) {
        mount.draft = undefined;
        mount.controller.abort();
        if (mount.instance)
          await this.cleanup(mount, () => mount.instance!.discard());
      }
      throw error;
    }

    const retired = retire.map((id) => prior.mounts.get(id)!);
    for (const mount of retired) {
      try {
        mount.instance?.quiesce?.();
      } catch (error) {
        this.report(mount.source.pluginId, error);
      }
    }
    for (const mount of staged) mount.draft = undefined;
    this.sources = sources;
    this.chosen = chosen;
    this.live = draft;
    for (const mount of draft.mounts.values()) {
      for (const { ids, child } of mount.followers) {
        if (
          child &&
          child.owners.some(
            (owner, index) => ownerOf(draft, ids[index]!) !== owner,
          )
        )
          child.controller.abort();
      }
    }
    for (const mount of retired) mount.instance?.withdraw();
    for (const mount of staged) mount.instance?.activate();
    for (const mount of retired) mount.controller.abort();
    const afterRetirement = new Map<Generation, () => void>();
    for (const mount of staged) {
      try {
        const start = mount.instance?.publish();
        if (start) afterRetirement.set(mount, start);
      } catch (error) {
        this.report(mount.source.pluginId, error);
      }
    }
    for (const mount of staged) {
      for (const start of mount.effects.splice(0)) {
        try {
          const cleanup = invoke(mount, start);
          if (cleanup) mount.cleanups.push(cleanup);
        } catch (error) {
          this.report(mount.source.pluginId, error);
        }
      }
    }
    for (const mount of draft.mounts.values())
      for (const follower of mount.followers)
        await this.refresh(mount, follower);
    for (const mount of retired) {
      for (const follower of mount.followers)
        await this.withdraw(mount, follower);
      for (const cleanup of mount.cleanups.reverse())
        await this.cleanup(mount, () => invoke(mount, cleanup));
      if (mount.instance)
        await this.cleanup(mount, () => mount.instance!.retire());
    }
    for (const [mount, start] of afterRetirement) {
      try {
        start();
      } catch (error) {
        this.report(mount.source.pluginId, error);
      }
    }
  }

  private async cleanup(mount: Generation, cleanup: Cleanup) {
    try {
      await cleanup();
    } catch (error) {
      this.report(mount.source.pluginId, error);
    }
  }

  private async withdraw(mount: Generation, follower: Follower) {
    const child = follower.child;
    if (!child) return;
    follower.child = undefined;
    child.controller.abort();
    const { cleanup } = child;
    if (cleanup) await this.cleanup(mount, () => invoke(mount, cleanup));
  }

  private async refresh(mount: Generation, follower: Follower) {
    const owners: Generation[] = [];
    for (const id of follower.ids) {
      const owner = ownerOf(this.live, id);
      const request = mount.source.manifest.optional.find(
        (item) => item.contract.id === id,
      )!;
      const offered = owner?.source.manifest.provides.find(
        (service) => service.id === id,
      );
      if (!owner || !offered || serviceIncompatibility(request, offered))
        return this.withdraw(mount, follower);
      owners.push(owner);
    }
    if (
      follower.child &&
      owners.every((owner, i) => follower.child?.owners[i] === owner)
    )
      return;
    await this.withdraw(mount, follower);
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      mount.controller.signal,
      ...owners.map((owner) => owner.controller.signal),
    ]);
    try {
      const { start } = follower;
      const child = this.reader(mount, follower.ids, signal);
      const cleanup = invoke(mount, () => start(child));
      follower.child = { controller, owners, cleanup: cleanup || undefined };
    } catch (error) {
      controller.abort();
      this.report(mount.source.pluginId, error);
    }
  }

  private listeners(
    owner: Generation,
    id: string,
    name: string,
    kind: Channel,
    key?: string,
  ) {
    const member = owner.source.manifest.provides.find(
      (contract) => contract.id === id,
    )?.members[name];
    const check = () => {
      if (ownerOf(this.live, id) !== owner || owner.controller.signal.aborted)
        throw Error("Service provider is not active: " + id);
    };
    check();
    if (
      !member ||
      member.kind !== kind ||
      !["event", "hook", "state"].includes(kind)
    )
      throw Error("Invalid service channel: " + id + "/" + name);
    const active = (item: Subscription) =>
      !item.signal.aborted && owner.subscriptions.has(item) && item.active();
    return [...owner.subscriptions]
      .filter(
        (item) =>
          item.id === id &&
          item.name === name &&
          item.keyed?.key === key &&
          active(item),
      )
      .map((item) => {
        const assertActive = () => {
          check();
          if (!active(item))
            throw Error("Service listener is no longer active");
        };
        const { fn } = item;
        const listen = async (value: unknown) => {
          assertActive();
          try {
            return await fn(value);
          } finally {
            assertActive();
          }
        };
        return Object.assign(listen, {
          pluginId: item.pluginId,
          detached: () => !active(item),
        });
      });
  }

  private reader(
    mount: Generation,
    ids: readonly string[],
    signal: AbortSignal,
  ): Reader {
    const { pluginId } = mount.source;
    const current = () => mount.draft ?? this.live;
    const identity = (lifetime: AbortSignal) =>
      Object.freeze({
        pluginId,
        get committed() {
          return mount.draft === undefined && !signal.aborted;
        },
        signal: lifetime,
      });
    const get = (id: string, cancellation?: AbortSignal) => {
      if (!ids.includes(id)) throw Error(`Undeclared service: ${id}`);
      const owner = ownerOf(current(), id);
      const methods = owner?.services.get(id);
      if (!owner || !methods) throw Error(`Missing service: ${id}`);
      const check = () => {
        signal.throwIfAborted();
        cancellation?.throwIfAborted();
        const view = current();
        if (view.mounts.get(pluginId) !== mount || ownerOf(view, id) !== owner)
          throw Error(`Stale service: ${id}`);
      };
      check();
      const caller = identity(
        AbortSignal.any([
          signal,
          owner.controller.signal,
          ...(cancellation ? [cancellation] : []),
        ]),
      );
      return Object.freeze(
        Object.fromEntries(
          Object.entries(methods).map(([name, method]) => [
            name,
            (...args: unknown[]) => {
              check();
              const value = invoke(owner, () => method(caller, ...args));
              if (
                value !== null &&
                typeof value === "object" &&
                "then" in value
              )
                return Promise.resolve(value).finally(check);
              check();
              return value;
            },
          ]),
        ),
      );
    };
    const on = (
      id: string,
      name: string,
      fn: Listener,
      args?: readonly unknown[],
    ) => {
      if (!ids.includes(id)) throw Error("Undeclared service: " + id);
      signal.throwIfAborted();
      const owner = ownerOf(current(), id);
      const member = owner?.source.manifest.provides.find(
        (contract) => contract.id === id,
      )?.members[name];
      if (
        !owner ||
        !member ||
        !["event", "hook", "state"].includes(member.kind) ||
        typeof fn !== "function"
      )
        throw Error("Invalid service channel: " + id + "/" + name);
      const watch = owner.source.watch;
      if (watch) {
        if (member.kind !== "event" && member.kind !== "state")
          throw Error("Cannot project decisions: " + id + "/" + name);
        const kind = member.kind;
        let disposed = false;
        let release: (() => void) | undefined;
        const live = () =>
          !disposed &&
          !signal.aborted &&
          this.live.mounts.get(pluginId) === mount &&
          ownerOf(this.live, id) === owner;
        const receive = async (value: unknown) => {
          if (!live()) return;
          try {
            await invoke(mount, () => fn(value));
          } catch (error) {
            if (live()) this.report(pluginId, error);
          }
        };
        const start = () => {
          if (!live()) return;
          const unsubscribe = watch(
            pluginId,
            id,
            name,
            kind,
            (value) => {
              void receive(value);
            },
            args,
          );
          if (live()) release = unsubscribe;
          else unsubscribe();
        };
        const remove = () => {
          if (disposed) return;
          disposed = true;
          signal.removeEventListener("abort", remove);
          release?.();
        };
        signal.addEventListener("abort", remove, { once: true });
        if (mount.draft) mount.effects.push(start);
        else start();
        return remove;
      }
      const key =
        member.kind === "hook"
          ? owner.source.hookKey?.(id, name, args)
          : undefined;
      const generation = mount.controller.signal;
      if (key !== undefined) {
        for (const item of owner.subscriptions) {
          if (
            item.id === id &&
            item.name === name &&
            item.keyed?.key === key &&
            item.keyed.owner === generation
          )
            throw Error(
              "Duplicate listener: " + id + "/" + name + " for " + key,
            );
        }
      }
      return subscribe(owner, {
        keyed: key === undefined ? undefined : { key, owner: generation },
        id,
        name,
        pluginId,
        signal,
        active: () => this.live.mounts.get(pluginId) === mount,
        fn: (value) => invoke(mount, () => fn(value)),
      });
    };
    const contribute = (
      id: string,
      name: string,
      key: string,
      component: unknown,
      options?: unknown,
    ) => {
      signal.throwIfAborted();
      if (!ids.includes(id)) throw Error("Undeclared service: " + id);
      const owner = ownerOf(current(), id);
      const outlet = owner?.outlets.get(id + "/" + name);
      if (!owner || !outlet || name.includes("/"))
        throw Error("Unknown outlet: " + id + "/" + name);
      if (
        typeof key !== "string" ||
        !key.trim() ||
        typeof component !== "function"
      )
        throw Error("Invalid slot contribution");
      if (options !== undefined && !owner.source.validateContribution)
        throw Error("Unexpected slot options: " + name);
      const accepted = owner.source.validateContribution?.(
        id,
        name,
        key,
        options,
        identity(signal),
      );
      const claims =
        owner.source.contributionKeys?.(id, name, key, accepted) ?? [];
      const keys = [
        JSON.stringify([id, name, key]),
        ...claims.map((claim) =>
          JSON.stringify([owner.source.pluginId, claim]),
        ),
      ];
      const { contributions } = mount;
      signal.throwIfAborted();
      if (
        new Set(keys).size !== keys.length ||
        keys.some((token) => contributions.has(token))
      )
        throw Error("Duplicate contribution: " + key);
      for (const token of keys) contributions.add(token);
      if (signal !== mount.controller.signal)
        signal.addEventListener(
          "abort",
          () => {
            for (const token of keys) contributions.delete(token);
          },
          { once: true },
        );
      const add = () => outlet.add(pluginId, signal, key, component, accepted);
      if (mount.draft) mount.effects.push(add);
      else add();
    };
    function log(level: LogLevel, message: string) {
      signal.throwIfAborted();
      if (
        !["debug", "info", "warn", "error"].includes(level) ||
        typeof message !== "string"
      )
        throw Error("Invalid plugin log");
      mount.instance?.log(level, message);
    }
    return { pluginId, signal, get, on, log, contribute };
  }

  private async apply(mount: Generation) {
    const { source } = mount;
    const { inject, optional, provides } = source.manifest;
    const reader = this.reader(
      mount,
      inject.map((item) => item.contract.id),
      mount.controller.signal,
    );
    let open = true;
    const check = () => {
      if (!open || mount.controller.signal.aborted)
        throw Error("Service registration closed");
    };
    try {
      for (const contract of provides)
        for (const [name, member] of Object.entries(contract.members))
          if (member.kind === "slot")
            mount.outlets.set(
              contract.id + "/" + name,
              createOutlet(this.report),
            );
      await source.apply({
        ...reader,
        listeners: (id, name, kind, key) =>
          this.listeners(mount, id, name, kind, key),
        outlet: (id, name) => {
          mount.controller.signal.throwIfAborted();
          const outlet = mount.outlets.get(id + "/" + name);
          if (!outlet || name.includes("/") || ownerOf(this.live, id) !== mount)
            throw Error("Not the active outlet owner: " + id + "/" + name);
          return outlet.store;
        },
        setting(key) {
          mount.controller.signal.throwIfAborted();
          const values = mount.source.configuration?.values;
          if (!values || !Object.hasOwn(values, key))
            throw Error("Undeclared setting: " + key);
          return values[key];
        },
        onSettingsChange(fn) {
          mount.controller.signal.throwIfAborted();
          if (typeof fn !== "function")
            throw Error("Expected a settings listener");
          mount.changes.add(fn);
          return () => mount.changes.delete(fn);
        },
        produce(id, name, handler) {
          check();
          const contract = provides.find((item) => item.id === id);
          if (
            !mount.services.has(id) ||
            contract?.runtime !== "server" ||
            !Object.hasOwn(contract.members, name) ||
            contract.members[name].kind !== "state"
          )
            throw Error("Expected a provided server state: " + id + "/" + name);
          mount.demand.add(id, name, handler);
        },
        provide(id, methods) {
          check();
          register(mount, id, methods);
        },
        effect(start) {
          check();
          mount.effects.push(start);
        },
        follow(ids, start) {
          check();
          const requested = [...ids];
          if (
            !requested.length ||
            requested.some(
              (id) => !optional.some((item) => item.contract.id === id),
            )
          )
            throw Error("Undeclared optional service");
          mount.followers.push({ ids: requested, start });
        },
      });
      for (const contract of provides)
        if (!mount.services.has(contract.id))
          throw Error(`Missing implementation for ${contract.id}`);
    } finally {
      open = false;
    }
  }
}
