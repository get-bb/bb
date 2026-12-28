import {
  serviceOwner,
  type GraphService,
} from "@get-bb/plugin-sdk/internal/graph-contract";

export interface UiEntry {
  readonly inject: readonly GraphService[];
  readonly optional?: readonly GraphService[];
  readonly provides: readonly GraphService[];
}

export interface UiServiceFacts {
  readonly entries: ReadonlyMap<string, UiEntry>;
  readonly expected: ReadonlySet<string>;
  readonly serverServices: ReadonlyMap<string, string | null> | null;
  isActive(pluginId: string): boolean;
}

type UiProvider =
  | { readonly kind: "plugin"; readonly pluginId: string }
  | { readonly kind: "loading" }
  | { readonly kind: "none" };

export type UiServiceState =
  | { readonly kind: "available" }
  | { readonly kind: "loading" }
  | { readonly kind: "missing"; readonly detail: string };

const AVAILABLE: UiServiceState = { kind: "available" };

function versionParts(version: string): readonly number[] {
  return version.split(".").map(Number);
}

function fits(wanted: string | undefined, found: string | null | undefined) {
  if (wanted === undefined || found === undefined || found === null)
    return true;
  const [major = 0, minor = 0] = versionParts(wanted);
  const [foundMajor = 0, foundMinor = 0] = versionParts(found);
  if (major !== foundMajor) return false;
  return major === 0 ? minor === foundMinor : foundMinor >= minor;
}

function checked(
  { id, version }: GraphService,
  found: string | null | undefined,
): UiServiceState {
  return fits(version, found)
    ? AVAILABLE
    : { kind: "missing", detail: `${id} ^${version} (found ${found})` };
}

function offered(facts: UiServiceFacts, pluginId: string, service: string) {
  return facts.entries
    .get(pluginId)
    ?.provides.find((provided) => provided.id === service);
}

export function uiProvider(facts: UiServiceFacts, service: string): UiProvider {
  const owner = serviceOwner(service);
  if (facts.expected.has(owner)) return { kind: "loading" };
  return offered(facts, owner, service) === undefined
    ? { kind: "none" }
    : { kind: "plugin", pluginId: owner };
}

export function uiServiceState(
  facts: UiServiceFacts,
  pluginId: string,
  service: GraphService,
): UiServiceState {
  if (service.core === true || service.on === "host") return AVAILABLE;
  if (service.on === "server") {
    if (serviceOwner(service.id) === pluginId || facts.serverServices === null)
      return AVAILABLE;
    const found = facts.serverServices.get(service.id);
    return found === undefined
      ? { kind: "missing", detail: service.id }
      : checked(service, found);
  }
  const provider = uiProvider(facts, service.id);
  if (provider.kind === "loading") return { kind: "loading" };
  if (provider.kind === "none") return { kind: "missing", detail: service.id };
  const fit = checked(
    service,
    offered(facts, provider.pluginId, service.id)?.version,
  );
  if (fit.kind !== "available") return fit;
  return facts.isActive(provider.pluginId)
    ? AVAILABLE
    : { kind: "missing", detail: service.id };
}

export function optionalUiProviders(
  facts: UiServiceFacts,
  { optional = [] }: UiEntry,
): readonly string[] {
  return optional.flatMap((service) => {
    if (service.core === true || service.on !== "app") return [];
    const provider = uiProvider(facts, service.id);
    return provider.kind === "plugin" ? [provider.pluginId] : [];
  });
}

export interface UiEntryState {
  readonly loading: boolean;
  readonly missing: readonly string[];
  readonly used: readonly string[];
  readonly optionalLoading: boolean;
}

export function uiEntryState(
  facts: UiServiceFacts,
  pluginId: string,
  entry: UiEntry,
): UiEntryState {
  const needed = entry.inject.map((service) =>
    uiServiceState(facts, pluginId, service),
  );
  const optional = (entry.optional ?? []).map((service) => ({
    id: service.id,
    state: uiServiceState(facts, pluginId, service),
  }));
  return {
    loading: needed.some(({ kind }) => kind === "loading"),
    missing: needed.flatMap((state) =>
      state.kind === "missing" ? [state.detail] : [],
    ),
    used: optional.flatMap(({ id, state }) =>
      state.kind === "available" ? [id] : [],
    ),
    optionalLoading: optional.some(({ state }) => state.kind === "loading"),
  };
}

export function hasPluginDependencies(
  pluginId: string,
  { inject, optional = [], provides }: UiEntry,
): boolean {
  return (
    provides.length > 0 ||
    [...inject, ...optional].some(
      ({ id, core, on }) =>
        core !== true && on !== "host" && serviceOwner(id) !== pluginId,
    )
  );
}
