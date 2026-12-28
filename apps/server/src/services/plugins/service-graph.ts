import { acceptedSettings } from "@get-bb/plugin-sdk/internal/host-policy";
import {
  readTags,
  bindBackground,
  createContextRuntime,
  createWatch,
  isServerCapability,
  describeRpcError,
  validateRpcValue,
} from "@get-bb/plugin-sdk/internal/host-policy";
import {
  envelope,
  isBbOnly,
  refuseBbOnly,
  serviceOwner,
  wireMethod,
  wireSubject,
  type GraphMember,
  type GraphService,
} from "@get-bb/plugin-sdk/internal/graph-contract";
import {
  applyGraphEntry,
  isGraphEntry,
  parseGraphEntry,
  publishedMember,
  type GraphEntry,
  type GraphProvider,
  type GraphPublication,
} from "@get-bb/plugin-sdk/internal/graph-runtime";
import {
  createServerEnv,
  settingsParts,
} from "@get-bb/plugin-sdk/internal/graph-server";
import type { definePlugin } from "@get-bb/plugin-sdk/next";
import {
  experimental_PluginRpcRefusal,
  type PluginSettingDescriptors,
  type StandardSchemaV1,
} from "@get-bb/plugin-sdk";
import type {
  PluginServiceCallRequest,
  PluginServiceInfo,
} from "@bb/server-contract";
import semver from "semver";
import { z } from "zod";
import { createKeyedLock } from "../lib/async-deduper.js";
import {
  coreContractIds,
  coreEvents,
  coreProvider,
  coreServiceIds,
  coreServiceOf,
} from "@get-bb/plugin/internal/core-services";
import type { PluginRpcHandler } from "./plugin-api.js";
import type { LoadedPlugin } from "./plugin-service-internal.js";

type PreviewEntry = ReturnType<typeof definePlugin>;
type Entry =
  | { readonly syntax: "preview"; readonly value: PreviewEntry }
  | { readonly syntax: "plugin"; readonly value: GraphEntry };
type Invoke = (
  owner: LoadedPlugin,
  label: string,
  run: () => unknown,
) => Promise<unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function previewOwner(key: string) {
  const match = /^([a-z0-9-]+):[a-zA-Z0-9_.-]+$/.exec(key);
  if (!match) throw new Error("Expected a plugin-id:service key, got " + key);
  return match[1]!;
}
const isPreviewKey = (key: string) => key.includes(":");

export function parseServerEntry(value: unknown): Entry {
  if (!isRecord(value) || !("apiVersion" in value)) {
    throw new Error(
      "server entry must default-export a factory (bb) => void or a definePlugin(...) value",
    );
  }
  if (isGraphEntry(value))
    return { syntax: "plugin", value: parseGraphEntry(value, "server") };
  if (value.apiVersion !== "context-preview.1") {
    throw new Error(
      "Unsupported server Context version: " + String(value.apiVersion),
    );
  }
  if (
    typeof value.apply !== "function" ||
    !isRecord(value.inject) ||
    !Object.values(value.inject).every((key) => typeof key === "string")
  ) {
    throw new Error("Invalid server Context definition");
  }
  return {
    syntax: "preview",
    value: {
      apiVersion: value.apiVersion,
      direct: value.direct === true,
      inject: { ...value.inject } as PreviewEntry["inject"],
      apply: value.apply.bind(value),
    },
  };
}

type Subscribe = NonNullable<Parameters<typeof createContextRuntime>[5]>;
type Binding = (consumer: AbortSignal, plugin: string) => object;
interface Mount {
  plugin: LoadedPlugin;
  runtime?: ReturnType<typeof createContextRuntime>;
  draft?: View;

  services: Map<string, Binding>;

  graph: Map<string, GraphProvider>;
  starts: (() => void)[];
}
export interface SettingsState {
  readonly values: Readonly<Record<string, unknown>>;

  readonly missing: readonly string[];
}
export interface Source {
  readonly entry: Entry;

  readonly order: string;

  readonly bundled: boolean;

  readonly published: boolean;

  readonly descriptors: PluginSettingDescriptors;

  readonly liveSettings: readonly string[];
  readonly keptSettings: readonly string[];
  readonly experiment?: { readonly key: string; readonly on: boolean };
  settings(): Promise<SettingsState>;
  create(): LoadedPlugin;
  publish(plugin: LoadedPlugin): void;
}
interface Node {
  source: Source;
  mount?: Mount;

  unset?: readonly string[];
}
interface Host {
  invoke: Invoke;
  run(plugin: LoadedPlugin, factory: () => Promise<void>): Promise<void>;
  discard(plugin: LoadedPlugin): Promise<void>;
  retire(plugin: LoadedPlugin): Promise<void>;
  suspend(id: string, detail: string): Promise<void>;
  wake(id: string): void;
  loaded(id: string): LoadedPlugin | undefined;
  swapped(service: string): void;
}

export type Selection = ReadonlyMap<string, string>;
export interface SelectionStore {
  read(): Selection;
  write(service: string, plugin: string | null): void;
}
export interface ProviderStores {
  readonly chosen: SelectionStore;
  readonly inUse: SelectionStore;
}
interface View {
  get(id: string): Node | undefined;
  ids(): Iterable<string>;
  selected(service: string): string | undefined;
}
const core = Symbol("core");
type Provider = string | typeof core | undefined;

function requirements({ entry }: Source): readonly string[] {
  if (entry.syntax === "plugin")
    return entry.value.inject.flatMap(({ id, on }) =>
      on === "server" ? [id] : [],
    );
  const keys = new Set<string>();
  for (const key of Object.values(entry.value.inject)) {
    const id = key.startsWith("@bb/") ? coreServiceOf(key) : key;
    if (id !== undefined) keys.add(id);
    else if (!isServerCapability(key)) keys.add(key);
  }
  return [...keys];
}
function offers(source: Source | undefined, service: string) {
  return declared(source, service) !== undefined;
}
function declared(source: Source | undefined, service: string) {
  return source?.entry.syntax === "plugin"
    ? source.entry.value.provides.find(({ id }) => id === service)
    : undefined;
}
function versionProblem(wanted?: GraphService, found?: GraphService) {
  if (wanted?.version === undefined || found?.version === undefined)
    return undefined;
  return semver.satisfies(`${found.version}.0`, `^${wanted.version}.0`)
    ? undefined
    : `${wanted.id} ^${wanted.version} (found ${found.version})`;
}
function has(mount: Mount | undefined, key: string) {
  return !!mount && (mount.services.has(key) || mount.graph.has(key));
}

export class ServiceGraph {
  private readonly nodes = new Map<string, Node>();
  private readonly optional = new Set<() => void>();
  private readonly lock = createKeyedLock<string>();
  private readonly live: View;
  private starting = false;

  constructor(
    private readonly host: Host,
    private readonly stores: ProviderStores,
  ) {
    this.live = {
      get: (id) => this.nodes.get(id),
      ids: () => this.nodes.keys(),
      selected: (service) => this.stores.chosen.read().get(service),
    };
  }

  async start(load: () => Promise<void>) {
    this.starting = true;
    try {
      await load();
    } finally {
      this.starting = false;
      this.rememberProviders();
      this.wakeReady();
    }
  }

  private rememberProviders() {
    if (this.starting) return;
    const { chosen, inUse } = this.stores;
    for (const service of this.serviceIds()) {
      const id = this.provider(service, this.live);
      const known = inUse.read().get(service);
      if (typeof id !== "string" || id === known) continue;
      if (!this.nodes.get(id)?.mount) continue;
      if (
        chosen.read().get(service) === id &&
        known !== undefined &&
        offers(this.nodes.get(known)?.source, service)
      )
        continue;
      inUse.write(service, id);
    }
  }

  transition<T>(run: () => Promise<T>) {
    return this.lock("graph", run);
  }

  has(id: string) {
    return this.nodes.has(id);
  }

  ids() {
    return this.nodes.keys();
  }

  waitingSettings(id: string): PluginSettingDescriptors | undefined {
    const node = this.nodes.get(id);
    return node && !node.mount ? node.source.descriptors : undefined;
  }

  restartsFor(id: string, settings: readonly string[]) {
    const node = this.nodes.get(id);
    if (node?.source.entry.syntax !== "plugin") return false;
    const { liveSettings } = node.source;
    return !node.mount || settings.some((key) => !liveSettings.includes(key));
  }

  candidates(service: string) {
    return [...this.nodes.keys()]
      .filter((id) => offers(this.nodes.get(id)?.source, service))
      .sort();
  }

  providerOf(service: string): string | undefined {
    const provider = this.provider(service, this.live);
    return provider === core ? undefined : provider;
  }

  selected(service: string) {
    return this.live.selected(service) ?? null;
  }

  choose(service: string, plugin: string | null) {
    const next = this.provider(service, {
      ...this.live,
      selected: () => plugin ?? undefined,
    });
    return typeof next === "string"
      ? next
      : (this.live.selected(service) ?? null);
  }

  private contracts(): Map<string, GraphService> {
    const found = new Map<string, GraphService>();
    const collect = (services: readonly GraphService[]) => {
      for (const service of services)
        if (!found.has(service.id)) found.set(service.id, service);
    };
    for (const id of this.serviceIds()) {
      const provider = this.providerOf(id);
      const active =
        provider === undefined
          ? undefined
          : declared(this.nodes.get(provider)?.source, id);
      if (active) found.set(id, active);
    }
    for (const { source } of this.nodes.values())
      if (source.entry.syntax === "plugin")
        collect(source.entry.value.provides);
    for (const { source } of this.nodes.values())
      if (source.entry.syntax === "plugin")
        collect(
          [...source.entry.value.inject, ...source.entry.value.optional].filter(
            ({ on }) => on === "host",
          ),
        );
    return found;
  }

  describeServices(): PluginServiceInfo[] {
    return [...this.contracts().values()]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((service) => {
        const owner = serviceOwner(service.id);
        const provider = this.provider(service.id, this.live);
        return {
          id: service.id,
          on: service.on === "host" ? ("host" as const) : ("server" as const),
          version: service.version ?? null,
          description: service.description ?? null,
          core: coreContractIds.has(service.id),
          ...(service.on === "host"
            ? {
                plugins: [owner],
                active: this.nodes.get(owner)?.mount ? owner : null,
                selected: null,
              }
            : {
                plugins: this.candidates(service.id),
                active: provider === core ? "core" : (provider ?? null),
                selected: this.live.selected(service.id) ?? null,
              }),
          members: Object.entries(service.members).map(([name, member]) =>
            describeMember(service, name, member),
          ),
        };
      });
  }

  request(
    call: PluginServiceCallRequest,
  ): { method: string; input: unknown } | { problem: string } {
    const service = this.contracts().get(call.service);
    if (!service || service.core)
      return {
        problem: coreContractIds.has(call.service)
          ? `"${call.service}" is a core service. Use bb's own commands for it.`
          : `No installed plugin provides "${call.service}"`,
      };
    const callable = Object.entries(service.members).flatMap(
      ([name, { kind }]) =>
        kind === "method" || kind === "state" ? [name] : [],
    );
    const member = callable.includes(call.member)
      ? service.members[call.member]
      : undefined;
    if (!member)
      return {
        problem: `"${service.id}" has no method or state named "${call.member}". It has: ${callable.join(", ") || "none"}.`,
      };
    if (call.id !== undefined && member.id === undefined)
      return { problem: `"${service.id}.${call.member}" takes no id` };
    if (call.input !== undefined && member.input === undefined)
      return { problem: `"${service.id}.${call.member}" takes no input` };
    if ((call.hostId !== undefined) !== (service.on === "host"))
      return {
        problem:
          service.on === "host"
            ? `"${service.id}" runs on machines, so the call needs a machine id`
            : `"${service.id}" runs on the server, so the call takes no machine id`,
      };
    const input = envelope(member).pack([
      ...(member.id === undefined ? [] : [call.id]),
      ...(member.input === undefined ? [] : [call.input]),
    ]);
    return {
      method: wireMethod(service.id, call.member),
      input: call.hostId === undefined ? input : { hostId: call.hostId, input },
    };
  }

  providedServices(id: string): { id: string; version: string | null }[] {
    return [...(this.nodes.get(id)?.mount?.graph.values() ?? [])]
      .filter(({ service }) => this.provider(service.id, this.live) === id)
      .map(({ service }) => ({
        id: service.id,
        version: service.version ?? null,
      }));
  }

  private serviceIds(): string[] {
    const ids = new Set<string>();
    for (const { source } of this.nodes.values())
      if (source.entry.syntax === "plugin")
        for (const { id } of source.entry.value.provides) ids.add(id);
    return [...ids];
  }

  private provider(service: string, view: View): Provider {
    if (isPreviewKey(service)) {
      const owner = previewOwner(service);
      return view.get(owner) ? owner : undefined;
    }
    const chosen = view.selected(service);
    if (chosen !== undefined && offers(view.get(chosen)?.source, service))
      return chosen;
    const owner = serviceOwner(service);
    const eligible = this.eligible(service, view);
    if (eligible.includes(owner)) return owner;
    if (coreServiceIds.has(service)) return core;
    const inUse = this.stores.inUse.read().get(service);
    if (inUse !== undefined && eligible.includes(inUse)) return inUse;
    return eligible.length === 1 && !this.starting ? eligible[0] : undefined;
  }

  private eligible(service: string, view: View): string[] {
    return [...view.ids()]
      .filter((id) => {
        const source = view.get(id)?.source;
        return (
          offers(source, service) &&
          (source!.bundled || !coreContractIds.has(service))
        );
      })
      .sort();
  }

  private standby(id: string, source: Source, view: View) {
    if (source.entry.syntax !== "plugin") return false;
    const { provides } = source.entry.value;
    return (
      provides.length > 0 &&
      provides.every(({ id: service }) => this.provider(service, view) !== id)
    );
  }
  private standbyDetail(id: string, source: Source, view: View) {
    const service =
      source.entry.syntax === "plugin"
        ? source.entry.value.provides[0]!.id
        : "";
    const provider = this.provider(service, view);
    const rivals = this.eligible(service, view);
    if (provider === undefined && rivals.length > 1)
      return `On standby: ${rivals.join(" and ")} provide ${service}. Choose one with bb plugin use ${service} <plugin-id>`;
    if (provider === undefined)
      return `On standby: use it for ${service} with bb plugin use ${service} ${id}`;
    return `On standby: ${service} is provided by ${typeof provider === "string" ? provider : "bb"}`;
  }

  idleDetail(id: string): string | undefined {
    const node = this.nodes.get(id);
    if (!node || node.mount) return undefined;
    if (this.standby(id, node.source, this.live))
      return this.standbyDetail(id, node.source, this.live);
    const waiting = this.waitsFor(node, this.live);
    return waiting.length ? this.waitingFor(node.source, waiting) : undefined;
  }

  unusedDetail(id: string): string | undefined {
    const entry = this.nodes.get(id)?.source.entry;
    if (entry?.syntax !== "plugin") return undefined;
    const problems = entry.value.optional.flatMap((wanted) => {
      const provider = this.provider(wanted.id, this.live);
      if (typeof provider !== "string") return [];
      const found = declared(this.live.get(provider)?.source, wanted.id);
      return versionProblem(wanted, found) ?? [];
    });
    return problems.length ? "Not using " + problems.join(", ") : undefined;
  }

  private waitsFor({ source, unset }: Node, view: View) {
    return [
      ...this.missing(source, view),
      ...(unset ?? []).map((key) => `setting ${key}`),
    ];
  }

  private missing(source: Source, view: View): string[] {
    return requirements(source).flatMap((key) => {
      const id = this.provider(key, view);
      if (id === core) return [];
      if (id === undefined) {
        const rivals = this.eligible(key, view);
        return [
          rivals.length > 1 ? `${key} (choose ${rivals.join(" or ")})` : key,
        ];
      }
      const node = view.get(id);
      const wanted =
        source.entry.syntax === "plugin"
          ? source.entry.value.inject.find((service) => service.id === key)
          : undefined;
      const problem = versionProblem(wanted, declared(node?.source, key));
      if (problem !== undefined) return [problem];
      return has(node?.mount, key) ? [] : [key];
    });
  }

  private waitingFor(source: Source, missing: readonly string[]) {
    return source.entry.syntax === "preview"
      ? "Waiting for Context services: " + missing.join(", ")
      : "Waiting for " + missing.join(", ");
  }

  ready(id: string) {
    const node = this.nodes.get(id);
    return (
      !!node &&
      !node.mount &&
      !node.unset?.length &&
      !this.standby(id, node.source, this.live) &&
      !this.missing(node.source, this.live).length
    );
  }

  outdated(experiment: (key: string) => boolean): string[] {
    return [...this.nodes].flatMap(([id, { source }]) =>
      source.experiment !== undefined &&
      experiment(source.experiment.key) !== source.experiment.on
        ? [id]
        : [],
    );
  }

  describe(id: string) {
    const node = this.nodes.get(id);
    if (!node) return;
    const { source, mount } = node;
    const { entry } = source;
    const requires =
      entry.syntax === "preview"
        ? [...new Set(Object.values(entry.value.inject))]
        : entry.value.inject.map((service) => service.id);
    const standby = !mount && this.standby(id, source, this.live);
    return {
      state: mount
        ? ("active" as const)
        : standby
          ? ("standby" as const)
          : ("waiting" as const),
      provides:
        entry.syntax === "plugin"
          ? entry.value.provides.map((service) => service.id).sort()
          : [...(mount?.services.keys() ?? [])].sort(),
      requires: requires.sort(),
      missing: standby ? [] : this.waitsFor(node, this.live),
    };
  }

  follow(
    service: string,
    change: (active?: GraphProvider, pluginId?: string) => void,
  ) {
    let current: GraphProvider | undefined;
    const check = () => {
      const id = this.provider(service, this.live);
      const pluginId = typeof id === "string" ? id : undefined;
      const next =
        pluginId === undefined
          ? undefined
          : this.nodes.get(pluginId)?.mount?.graph.get(service);
      if (next === current) return;
      current = next;
      change(next, pluginId);
    };
    this.optional.add(check);
    check();
  }

  private refreshOptional() {
    for (const check of [...this.optional]) check();
  }

  private wakeReady() {
    for (const id of [...this.nodes.keys()])
      if (this.ready(id)) this.host.wake(id);
  }

  private affected(before: View, after: View, target?: string): string[] {
    const dirty = new Set(target === undefined ? [] : [target]);
    for (let grew = true; grew;) {
      grew = false;
      for (const [id, { source, mount }] of this.nodes) {
        if (!mount || dirty.has(id)) continue;
        const moved = requirements(source).some((key) => {
          const next = this.provider(key, after);
          return (
            next !== this.provider(key, before) ||
            (typeof next === "string" && dirty.has(next))
          );
        });
        if (!moved) continue;
        dirty.add(id);
        grew = true;
      }
    }
    const order: string[] = [];
    const visited = new Set<string>();
    const visit = (id: string) => {
      if (visited.has(id)) return;
      visited.add(id);
      const source = after.get(id)?.source;
      for (const key of source ? requirements(source) : []) {
        const next = this.provider(key, after);
        if (typeof next === "string" && dirty.has(next)) visit(next);
      }
      order.push(id);
    };
    for (const id of dirty) visit(id);
    return order;
  }

  private refuseCycle(target: string, view: View) {
    const seen = new Set<string>();
    const visit = (id: string, path: readonly string[]) => {
      const source = view.get(id)?.source;
      for (const key of source ? requirements(source) : []) {
        const next = this.provider(key, view);
        if (next === target)
          throw new Error(
            "Cyclic Context dependency: " + [...path, id, target].join(" → "),
          );
        if (typeof next !== "string" || seen.has(next)) continue;
        seen.add(next);
        visit(next, [...path, id]);
      }
    };
    visit(target, []);
  }

  async remove(id: string) {
    const node = this.nodes.get(id);
    if (!node) return;
    const before: View = {
      ...this.live,
      get: (key) => (key === id ? node : this.nodes.get(key)),
      ids: () => new Set([...this.nodes.keys(), id]),
    };
    this.nodes.delete(id);

    const lost = this.affected(before, this.live, id).filter(
      (other) => other !== id,
    );
    const suspended: { id: string; source: Source }[] = [];
    for (const other of lost.reverse()) {
      const child = this.nodes.get(other)!;
      child.mount = undefined;
      suspended.push({ id: other, source: child.source });
    }
    this.rememberProviders();
    this.refreshOptional();
    for (const { id: other, source } of suspended) {
      const missing = this.missing(source, this.live);
      await this.host.suspend(
        other,
        missing.length ? this.waitingFor(source, missing) : "Restarting",
      );
    }
    this.wakeReady();
  }

  async stage(
    target: string,
    request: Source,
    choose?: { readonly service: string; readonly plugin: string | null },
  ) {
    if (request.entry.syntax === "plugin" && request.published)
      refuseBbOnly([
        ...request.entry.value.inject,
        ...request.entry.value.provides,
      ]);
    if (request.entry.syntax === "plugin" && !request.bundled)
      for (const { id } of request.entry.value.provides)
        if (coreServiceIds.has(id))
          throw new Error(
            `Only a plugin that ships with bb can provide "${id}" for now`,
          );
    const draft = new Map<string, Node>([[target, { source: request }]]);
    const view: View = {
      get: (id) => draft.get(id) ?? this.nodes.get(id),
      ids: () => new Set([...this.nodes.keys(), ...draft.keys()]),
      selected: (service) =>
        choose?.service === service
          ? (choose.plugin ?? undefined)
          : this.live.selected(service),
    };
    this.refuseCycle(target, view);
    const before = this.nodes.get(target)?.source.experiment;
    const toggled =
      request.experiment !== undefined &&
      before !== undefined &&
      request.experiment.on !== before.on;
    const changes: LoadedPlugin[] = [];
    const replaced: LoadedPlugin[] = [];
    let pending: string | undefined;
    let was: View = this.live;
    const rollback = async () => {
      for (const { mount } of [...draft.values()].reverse()) {
        if (!mount) continue;
        mount.draft = undefined;
        await this.host.discard(mount.plugin);
      }
    };
    try {
      for (const id of this.affected(this.live, view, target)) {
        const previous = this.nodes.get(id);
        const source = id === target ? request : previous!.source;
        if (this.standby(id, source, view)) {
          draft.set(id, { source });
          if (id === target) pending = this.standbyDetail(id, source, view);
          continue;
        }
        const missing = this.missing(source, view);
        const settings = await source.settings();
        const waiting = [
          ...missing,
          ...settings.missing.map((key) => `setting ${key}`),
        ];
        if (waiting.length) {
          const detail = this.waitingFor(source, waiting);

          if (previous?.mount && missing.length && !toggled)
            throw new Error(id + ": " + detail);
          draft.set(id, { source, unset: settings.missing });
          if (id === target) pending = detail;
          continue;
        }
        const mount: Mount = {
          plugin: source.create(),
          draft: view,
          services: new Map(),
          graph: new Map(),
          starts: [],
        };
        draft.set(id, { source, mount });
        changes.push(mount.plugin);
        if (previous?.mount) replaced.push(previous.mount.plugin);
        await this.host.run(mount.plugin, () =>
          source.entry.syntax === "plugin"
            ? this.applyPlugin(mount, source, source.entry.value, settings)
            : this.applyPreview(mount, source.entry.value),
        );
      }
    } catch (error) {
      await rollback();
      throw error;
    }

    return {
      candidate: draft.get(target)?.mount?.plugin,
      changes,
      pending,
      rollback,
      saveChoice: () => {
        if (!choose) return;
        const previous = this.live.selected(choose.service);
        this.stores.chosen.write(choose.service, choose.plugin);
        was = {
          ...this.live,
          selected: (service) =>
            service === choose.service ? previous : this.live.selected(service),
        };
      },
      commit: async () => {
        const moved = new Set<string>();
        for (const id of new Set([
          ...this.serviceIds(),
          ...[...draft.values()].flatMap(({ source }) =>
            source.entry.syntax === "plugin"
              ? source.entry.value.provides.map((service) => service.id)
              : [],
          ),
        ]))
          if (this.provider(id, was) !== this.provider(id, view)) moved.add(id);
        const stopped = new Map<string, string>();
        for (const [id, node] of draft) {
          if (node.mount) node.mount.draft = undefined;
          else if (this.nodes.get(id)?.mount)
            stopped.set(
              id,
              this.standby(id, node.source, view)
                ? this.standbyDetail(id, node.source, view)
                : this.waitingFor(node.source, this.waitsFor(node, view)),
            );
          this.nodes.set(id, node);
        }
        for (const [id, node] of this.nodes) {
          if (!node.mount || draft.has(id)) continue;
          if (!this.standby(id, node.source, this.live)) continue;
          node.mount = undefined;
          stopped.set(id, this.standbyDetail(id, node.source, this.live));
        }
        this.rememberProviders();
        try {
          for (const { source, mount } of draft.values()) {
            if (!mount) continue;
            source.publish(mount.plugin);
            for (const start of mount.starts.splice(0))
              await this.host
                .invoke(mount.plugin, "effect", start)
                .catch(() => {});
          }
        } finally {
          this.refreshOptional();
          for (const plugin of replaced.reverse())
            if (!plugin.released.signal.aborted) await this.host.retire(plugin);
          for (const [id, detail] of stopped)
            await this.host.suspend(id, detail);
          for (const service of moved) this.host.swapped(service);
          this.wakeReady();
        }
      },
    };
  }

  private isCurrent(mount: Mount) {
    return (
      this.nodes.get(mount.plugin.pluginId)?.mount === mount &&
      !mount.plugin.stopping.signal.aborted
    );
  }

  private resolve(
    mount: Mount,
    service: GraphService,
    registering: () => boolean,
  ): GraphProvider {
    const { plugin } = mount;
    const view = mount.draft ?? this.live;
    const id = this.provider(service.id, view);
    if (id === core)
      return coreProvider(
        service,
        (signal) => ({
          api: plugin.handle.api,
          products: this.products(mount, signal),
          background: bindBackground(
            plugin.handle.api.background,
            signal,
            registering,
          ),
        }),
        plugin.released.signal,
      );
    const provider =
      id === undefined ? undefined : view.get(id)?.mount?.graph.get(service.id);
    if (!provider) throw new Error(`"${service.id}" is not available`);
    return provider;
  }

  private products(mount: Mount, signal: AbortSignal) {
    return mount.plugin.handle.products(
      signal,
      () => this.isCurrent(mount),
      true,
    );
  }

  private isPublished(id: string) {
    return this.nodes.get(id)?.source.published === true;
  }

  private observer(
    mount: Mount,
    keys: readonly string[],
    find: (key: string) => unknown,
    run: (signal: AbortSignal) => void,
  ) {
    const { plugin } = mount;
    const signal = plugin.stopping.signal;
    let active: AbortController | undefined;
    let previous: unknown[] = [];
    const stop = () => {
      this.optional.delete(check);
      signal.removeEventListener("abort", stop);
      active?.abort();
    };
    const check = () => {
      if (!this.optional.has(check) || mount.draft) return;
      if (!this.isCurrent(mount)) {
        stop();
        return;
      }
      const next = keys.map(find);
      if (previous.length && next.every((value, i) => value === previous[i]))
        return;
      previous = next;
      active?.abort();
      if (!this.optional.has(check) || next.includes(undefined)) return;
      const child = new AbortController();
      active = child;
      void this.host
        .invoke(plugin, "optional service setup", () => {
          if (!child.signal.aborted) run(child.signal);
        })
        .catch(() => child.abort());
    };
    this.optional.add(check);
    signal.addEventListener("abort", stop, { once: true });
    check();
    return stop;
  }

  private async applyPlugin(
    mount: Mount,
    source: Source,
    entry: GraphEntry,
    settings: SettingsState,
  ) {
    const { plugin } = mount;
    const { handle } = plugin;
    const signal = plugin.stopping.signal;
    const stored = handle.api.settings.define(source.descriptors);
    let registering = true;
    const live = () => this.isCurrent(mount);
    const env = createServerEnv(entry, {
      api: handle.api,
      signal,
      products: handle.products(signal, live, true),
      hooks: {
        api: handle.api.experimental_hooks,
        contributions: handle.contributions,
        records: handle.hooks,
      },
      coreEvents,
      order: source.order,
      ...settingsParts(settings.values, source.liveSettings, {
        onChange: (listener) =>
          stored.onChange((next) =>
            listener(
              acceptedSettings(source.descriptors, next, source.keptSettings),
            ),
          ),
        save: (next) => stored.experimental_set(next as never),
        invoke: (label, run) => this.host.invoke(plugin, label, run),
      }),
      registering: () => registering,
      live,
      invoke: (label, run) => this.host.invoke(plugin, label, run),
      provider: (service) => this.resolve(mount, service, () => registering),
      machineOwner: (id) =>
        id === plugin.pluginId ? handle.api : this.host.loaded(id)?.handle.api,
      observe: (services, run) =>
        this.observer(
          mount,
          services.map(({ id }) => id),
          (key) => {
            const service = services.find(({ id }) => id === key)!;
            if (service.on === "host") return service.id;
            if (isBbOnly(service) && this.isPublished(plugin.pluginId))
              return undefined;
            const id = this.provider(key, this.live);
            if (id === undefined || id === core) return id;
            if (
              versionProblem(service, declared(this.nodes.get(id)?.source, key))
            )
              return undefined;
            return this.nodes.get(id)?.mount?.graph.get(key);
          },
          (child) => run(child, env.resolve),
        ),
      registerRpc: (contract, handlers, options) =>
        handle.registerRpc(contract, handlers, options),
      provided: (provider, publication) => {
        mount.graph.set(provider.service.id, provider);
        for (const [key, members] of Object.entries(
          provider.service.formerly ?? {},
        ))
          mount.services.set(
            key,
            previewClient(provider, publication, members),
          );
      },
      whenLive(run) {
        if (live() && !mount.draft)
          void this.invoke("effect", run).catch(() => {});
        else mount.starts.push(run);
      },
      onStop: (cleanup) => void handle.disposeHooks.push(cleanup),
    });
    try {
      if (source.experiment?.on === false)
        handle.api.agents.configure(() => ({ tools: [], skills: [] }));
      await applyGraphEntry(entry, env);
    } finally {
      registering = false;
    }
  }

  private async applyPreview(mount: Mount, entry: PreviewEntry) {
    const { plugin } = mount;
    const id = plugin.pluginId;
    const signal = plugin.stopping.signal;
    let registering = true;
    const lookup = (key: string, view: View) =>
      view.get(previewOwner(key))?.mount?.services.get(key);
    const provide = (key: string, methods: unknown, scoped = false) => {
      if (!registering || signal.aborted)
        throw new Error("Service registration closed: " + key);
      if (previewOwner(key) !== id)
        throw new Error("Cannot provide another plugin's service: " + key);
      if (mount.services.has(key))
        throw new Error("Duplicate Context service: " + key);
      if (!isRecord(methods) || (!scoped && !Object.keys(methods).length))
        throw new Error("Expected service methods: " + key);
      const wrapped = Object.entries(methods).map(([name, method]) => {
        if (typeof method !== "function" || name === "then")
          throw new Error("Invalid service method: " + name);
        return [
          name,
          async (consumer: AbortSignal, ...args: unknown[]) => {
            const check = () => {
              if (
                signal.aborted ||
                (!mount.draft && this.nodes.get(id)?.mount !== mount)
              )
                throw new Error("Stale Context service: " + key);
              consumer.throwIfAborted();
            };
            check();
            const value = await this.host.invoke(plugin, key + "." + name, () =>
              Reflect.apply(
                method,
                methods,
                scoped ? [AbortSignal.any([consumer, signal]), ...args] : args,
              ),
            );
            check();
            return value;
          },
        ] as const;
      });
      mount.services.set(key, (consumer) =>
        Object.freeze(
          Object.fromEntries(
            wrapped.map(([name, method]) => [
              name,
              method.bind(undefined, consumer),
            ]),
          ),
        ),
      );
    };
    const get = (key: string) => {
      signal.throwIfAborted();
      if (previewOwner(key) === id) return undefined;
      const staged = Object.values(entry.inject).includes(key);
      return lookup(key, (staged && mount.draft) || this.live)?.(signal, id);
    };

    try {
      const current = () => this.isCurrent(mount);
      const products = plugin.handle.products(signal, current, entry.direct);
      const subscribe =
        (keys: readonly string[]): Subscribe =>
        (service, name, listener, options) => {
          signal.throwIfAborted();
          if (!keys.includes(service.key))
            throw Error("Undeclared service: " + service.key);
          const owner = previewOwner(service.key);
          const source = (mount.draft ?? this.live).get(owner)?.mount;
          const schema = service.options.events?.[name];
          if (
            !source?.runtime ||
            !schema ||
            !Object.hasOwn(service.options.events!, name)
          )
            throw Error("Unknown service event: " + name);
          const subscription = new AbortController();
          const lifetime = AbortSignal.any([
            signal,
            subscription.signal,
            ...(options?.signal ? [options.signal] : []),
          ]);
          const active = () =>
            current() &&
            !lifetime.aborted &&
            this.nodes.get(owner)?.mount === source;
          source.runtime.receive(
            service.key,
            name,
            async (value) => {
              if (!active()) return;
              await this.host.invoke(
                plugin,
                service.key + "/" + name,
                async () => {
                  const result = await schema["~standard"].validate(value);
                  if (!result.issues && active()) await listener(result.value);
                },
              );
            },
            lifetime,
          );
          return () => subscription.abort();
        };
      mount.runtime = createContextRuntime(
        plugin.handle.api,
        signal,
        products,
        entry.inject,
        {
          api: plugin.handle.api.experimental_hooks,
          contributions: plugin.handle.contributions,
          records: plugin.handle.hooks,
          registering: () => registering,
          current,
        },
        subscribe(Object.values(entry.inject)),
      );
      await entry.apply(plugin.handle.api, {
        signal,
        products,
        runtime: mount.runtime,
        observe: (keys, run) => {
          if (keys.some((key) => previewOwner(key) === id))
            throw Error("Cannot inject own service");
          return this.observer(
            mount,
            keys,
            (key) => lookup(key, this.live),
            (child) =>
              run(
                child,
                (key) =>
                  keys.includes(key)
                    ? lookup(key, this.live)?.(child, id)
                    : undefined,
                subscribe(keys),
              ),
          );
        },
        readTags,
        watch: createWatch(plugin.handle.api.rpc, signal),
        get,
        provide,
        publish(key, methods, { contract, handlers, options }) {
          provide(key, methods, true);
          try {
            if (Object.keys(contract).length)
              plugin.handle.registerRpc(contract, handlers, options);
          } catch (error) {
            mount.services.delete(key);
            throw error;
          }
        },
      });
    } finally {
      registering = false;
    }
  }
}

function previewClient(
  provider: GraphProvider,
  { contract, handlers }: GraphPublication,
  members: Readonly<Record<string, string>>,
): Binding {
  // A V1 name that now belongs to a member with an id still takes one object.
  const isV1Call = (target: string) =>
    provider.service.members[target]?.id !== undefined &&
    Object.hasOwn(contract, target);
  return (signal, plugin) => {
    const client = provider.client({
      plugin,
      signal,
      order: "",
      live: () => !signal.aborted,
      invoke: async (_label, run) => run(),
    });
    const viaAlias =
      (method: string) =>
      async (input: unknown, options?: { signal?: AbortSignal }) => {
        const lifetime = options?.signal
          ? AbortSignal.any([signal, options.signal])
          : signal;
        lifetime.throwIfAborted();
        const fail = (error: Parameters<typeof describeRpcError>[0]) => {
          throw new Error(`${method}: ${describeRpcError(error)}`);
        };
        const { input: accepts, output } = contract[method]!;
        const value = await validateRpcValue(accepts, input, "input", fail);
        const result = await handlers[method]!(value, {
          plugin,
          user: null,
          signal: lifetime,
        });
        lifetime.throwIfAborted();
        return validateRpcValue(output, result, "output", fail);
      };
    return Object.freeze(
      Object.fromEntries(
        Object.entries(members).map(([name, target]) => [
          name,
          Object.hasOwn(provider.service.members, target) && !isV1Call(target)
            ? Reflect.get(client, target)
            : viaAlias(target),
        ]),
      ),
    );
  };
}

function describeMember(
  service: GraphService,
  name: string,
  member: GraphMember,
): PluginServiceInfo["members"][number] {
  const { input, output } =
    service.core || member.kind === "local"
      ? { input: null, output: null }
      : publishedMember(member);
  return {
    name,
    kind: member.kind,
    description: member.description ?? null,
    id: member.id !== undefined,
    inputSchema: input,
    outputSchema: output,
  };
}

const anything: StandardSchemaV1 = {
  "~standard": {
    version: 1,
    vendor: "bb",
    validate: (value) => ({ value }),
  },
};
const machineRequest = z.object({
  hostId: z.string().min(1),
  input: z.unknown(),
});

export function machineRelay(
  plugin: LoadedPlugin,
  method: string,
): PluginRpcHandler | undefined {
  if (plugin.hostArtifact === null) return undefined;
  return {
    declarations: {},
    publication: null,
    inputSchema: anything,
    outputSchema: anything,
    handler(request, { experimental_signal: signal }) {
      const parsed = machineRequest.safeParse(request);
      if (!parsed.success)
        throw new experimental_PluginRpcRefusal({
          code: "not_found",
          message: `"${wireSubject(method)}" is not available right now`,
        });
      const { hostId, input } = parsed.data;
      return plugin.handle.api.hosts
        .experimental_client({
          contract: { [method]: { input: anything, output: anything } },
        })
        .call(method, input ?? null, { hostId, signal });
    },
  };
}
