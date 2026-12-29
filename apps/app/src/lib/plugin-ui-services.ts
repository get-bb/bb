import {
  serviceOwner,
  type GraphService,
} from "@get-bb/plugin-sdk/internal/graph-contract";

export interface UiEntry {
  readonly inject: readonly GraphService[];
  readonly optional?: readonly GraphService[];
  readonly provides: readonly GraphService[];
}

export interface ServerService {
  readonly version: string | null;
  readonly plugin: string;
}

export interface UiServiceFacts {
  readonly entries: ReadonlyMap<string, UiEntry>;
  readonly expected: ReadonlySet<string>;
  readonly serverServices: ReadonlyMap<string, ServerService> | null;
  readonly picks: ReadonlyMap<string, string>;
  isActive(pluginId: string): boolean;
}

type UiProvider =
  | { readonly kind: "plugin"; readonly pluginId: string }
  | { readonly kind: "loading" }
  | { readonly kind: "none"; readonly choices: readonly string[] };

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

export function uiProviders(
  { entries }: Pick<UiServiceFacts, "entries">,
  service: string,
): readonly string[] {
  return [...entries]
    .filter(([, { provides }]) => provides.some(({ id }) => id === service))
    .map(([pluginId]) => pluginId)
    .sort();
}

function serverProviders(
  { serverServices }: UiServiceFacts,
  owner: string,
): readonly string[] {
  return [...(serverServices ?? [])]
    .filter(
      ([id, { plugin }]) => serviceOwner(id) === owner && plugin !== owner,
    )
    .map(([, { plugin }]) => plugin);
}

export function uiProvider(facts: UiServiceFacts, service: string): UiProvider {
  const owner = serviceOwner(service);
  for (const pluginId of [
    facts.picks.get(service),
    ...serverProviders(facts, owner),
    owner,
  ]) {
    if (pluginId === undefined) continue;
    if (facts.expected.has(pluginId)) return { kind: "loading" };
    if (offered(facts, pluginId, service) !== undefined)
      return { kind: "plugin", pluginId };
  }
  if (facts.expected.size > 0) return { kind: "loading" };
  const choices = uiProviders(facts, service);
  return choices.length === 1
    ? { kind: "plugin", pluginId: choices[0]! }
    : { kind: "none", choices };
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
      : checked(service, found.version);
  }
  const provider = uiProvider(facts, service.id);
  if (provider.kind === "loading") return { kind: "loading" };
  if (provider.kind === "none")
    return {
      kind: "missing",
      detail:
        provider.choices.length === 0
          ? service.id
          : `${service.id} (choose ${provider.choices.join(" or ")})`,
    };
  const fit = checked(
    service,
    offered(facts, provider.pluginId, service.id)?.version,
  );
  if (fit.kind !== "available") return fit;
  return provider.pluginId === pluginId || facts.isActive(provider.pluginId)
    ? AVAILABLE
    : { kind: "missing", detail: service.id };
}

function uiProvidersOf(
  facts: UiServiceFacts,
  services: readonly GraphService[],
): readonly string[] {
  return services.flatMap((service) => {
    if (service.core === true || service.on !== "app") return [];
    const provider = uiProvider(facts, service.id);
    return provider.kind === "plugin" ? [provider.pluginId] : [];
  });
}

export function optionalUiProviders(
  facts: UiServiceFacts,
  { optional = [] }: UiEntry,
): readonly string[] {
  return uiProvidersOf(facts, optional);
}

export function usedUiProviders(
  facts: UiServiceFacts,
  { inject, optional = [] }: UiEntry,
): readonly string[] {
  return uiProvidersOf(facts, [...inject, ...optional]);
}

export interface UiEntryState {
  readonly standby: string | null;
  readonly serves: readonly string[];
  readonly loading: boolean;
  readonly missing: readonly string[];
  readonly used: readonly string[];
  readonly optionalLoading: boolean;
}

function standbyDetail({
  id,
  provider,
}: {
  readonly id: string;
  readonly provider: UiProvider;
}): string {
  return provider.kind === "plugin"
    ? `On standby: ${provider.pluginId} provides ${id}`
    : `On standby: choose which plugin provides ${id} in Settings`;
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
  const provided = entry.provides.map(({ id }) => ({
    id,
    provider: uiProvider(facts, id),
  }));
  const serves = provided.flatMap(({ id, provider }) =>
    provider.kind === "plugin" && provider.pluginId === pluginId ? [id] : [],
  );
  const loading =
    needed.some(({ kind }) => kind === "loading") ||
    provided.some(({ provider }) => provider.kind === "loading");
  return {
    standby:
      provided.length === 0 || loading || serves.length > 0
        ? null
        : standbyDetail(provided[0]!),
    serves,
    loading,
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
