import {
  Hosts,
  Providers,
  System,
  Threads,
  type Client,
  type Provided,
} from "@get-bb/plugin";
import { Plugins } from "@get-bb/plugin/experimental";
import { definePlugin, type ServerContext } from "@get-bb/plugin/server";
import { UsageReports, UsageSources, type UsageRequest } from "./contract.js";
import {
  normalizeUsageMeasurement,
  selectUsageResources,
} from "./usage-normalization.js";
import {
  type ProviderUsage,
  type UsageMachine,
  type UsageProvider,
  type UsageSnapshot,
} from "./usage-schema.js";

import {
  type UsageResourceList,
  type UsageMeasurement,
  usageFetchMethod,
  usageListMethod,
  usageMeasurementSchema,
  usageResourceListSchema,
  type UsageResource as Resource,
} from "./usage-source-schema.js";

interface SourceResult {
  pluginId: string;
  label: string | null;
  resources: UsageResourceList["resources"];
  error: string | null;
}

const TINT_COLOR_PATTERN =
  /^(#[0-9a-f]{3,8}|(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color)\([-+.%\w\s,/]*\)|[a-z]{3,20})$/iu;

function normalizedTint(
  tint: { light: string; dark: string } | undefined,
): { light: string; dark: string } | null {
  if (
    tint === undefined ||
    !TINT_COLOR_PATTERN.test(tint.light.trim()) ||
    !TINT_COLOR_PATTERN.test(tint.dark.trim())
  ) {
    return null;
  }
  return { light: tint.light.trim(), dark: tint.dark.trim() };
}

function normalizedUsage(
  usage: Resource["usage"] | undefined,
): ProviderUsage | null {
  if (usage === undefined) return null;
  switch (usage.status) {
    case "ok":
      return {
        status: "ok",
        accountEmail: usage.accountEmail || null,
        planLabel: usage.planLabel || null,
        windows: usage.windows.map((window) => ({
          label: window.label,
          usedPercent: window.usedPercent,
          resetsAt: window.resetsAt || null,
          cost: window.cost ?? null,
        })),
      };
    case "not_installed":
      return { status: "not_installed" };
    case "unauthenticated":
      return { status: "unauthenticated" };
    case "expired":
      return { status: "expired" };
    case "error":
      return {
        status: "error",
        message: usage.message || "Usage could not be collected.",
      };
  }
}

type Provider = NonNullable<
  Awaited<ReturnType<Client<typeof Providers>["catalog"]>>[number]["info"]
>;
type ProviderMetadata = Pick<
  Provider,
  "id" | "displayName" | "logoUrl" | "icon" | "strings"
>;

function normalizedProvider(
  provider: ProviderMetadata,
  usage: Resource["usage"] | undefined,
): UsageProvider {
  return {
    id: provider.id,
    providerId: provider.id,
    accountLabel: null,
    displayName: provider.displayName,
    logoUrl: provider.logoUrl,
    icon: provider.icon ?? null,
    strings: { iconTint: normalizedTint(provider.strings?.iconTint) },
    signInHint:
      provider.strings?.signInHint ??
      "Sign in to " + provider.displayName + ", then reload usage.",
    expiredHint:
      provider.strings?.expiredHint ??
      "Your " +
        provider.displayName +
        " session expired. Sign in again, then reload usage.",
    usage: normalizedUsage(usage),
  };
}

function resourceProvider(
  resource: UsageResourceList["resources"][number],
  measurement: UsageMeasurement | undefined,
  pluginId: string,
  providers: ProviderMetadata[],
): UsageProvider {
  const metadata = providers.find(
    (provider) => provider.id === resource.providerId,
  );
  return {
    ...normalizedProvider(
      metadata ?? {
        id: resource.providerId,
        displayName: resource.providerId,
        logoUrl: null,
      },
      measurement?.usage,
    ),
    ...(resource.scope.kind === "shared"
      ? {
          signInHint:
            "Sign in to this account in the source plugin’s settings, then reload usage.",
          expiredHint:
            "This account’s session expired. Sign in again in the source plugin’s settings, then reload usage.",
        }
      : {}),
    id: `${pluginId}:${resource.id}`,
    accountLabel:
      resource.scope.kind === "shared"
        ? (measurement?.usage.accountEmail ?? resource.label)
        : null,
  };
}

interface UsageSource {
  readonly pluginId: string;
  readonly displayName: string;
  list(signal: AbortSignal): Promise<UsageResourceList>;
  read(
    request: { resourceId: string; refresh: boolean },
    signal: AbortSignal,
  ): Promise<UsageMeasurement>;
}

function until<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

async function findSources(
  hooks: Pick<Provided<typeof UsageSources>, "listeners">,
  plugins: Client<typeof Plugins>,
  signal: AbortSignal,
): Promise<UsageSource[]> {
  signal.throwIfAborted();
  const published = await plugins.experimental_discoverRpc({
    method: usageListMethod,
    signal,
  });
  signal.throwIfAborted();
  const names = new Map(
    published.map(({ pluginId, displayName }) => [pluginId, displayName]),
  );
  const readers = new Map(
    hooks.listeners("read").map((read) => [read.plugin, read]),
  );
  const answering = hooks.listeners("list").flatMap((list): UsageSource[] => {
    const read = readers.get(list.plugin);
    if (read === undefined) return [];
    return [
      {
        pluginId: list.plugin,
        displayName: names.get(list.plugin) ?? list.plugin,
        list: (signal) => until(signal, list({})),
        read: (request, signal) => until(signal, read(request)),
      },
    ];
  });
  const answered = new Set(answering.map(({ pluginId }) => pluginId));
  const older = published
    .filter(({ pluginId }) => !answered.has(pluginId))
    .map((source) => olderSource(plugins, source));
  return [...answering, ...older];
}

function olderSource(
  plugins: Client<typeof Plugins>,
  { pluginId, displayName }: { pluginId: string; displayName: string },
): UsageSource {
  return {
    pluginId,
    displayName,
    async list(signal) {
      const resources = await plugins.callRpc({
        pluginId,
        method: usageListMethod,
        input: {},
        outputSchema: usageResourceListSchema,
        signal,
      });
      signal.throwIfAborted();
      return resources;
    },
    async read(request, signal) {
      const measurement = await plugins.callRpc({
        pluginId,
        method: usageFetchMethod,
        input: request,
        outputSchema: usageMeasurementSchema,
        signal,
      });
      signal.throwIfAborted();
      return measurement;
    },
  };
}

const inject = [Hosts, Plugins, Providers, System, Threads] as const;
const provides = [UsageReports, UsageSources] as const;
export default definePlugin({ inject, provides, apply: providerUsagePlugin });

function providerUsagePlugin(
  ctx: ServerContext<typeof inject, typeof provides>,
): void {
  const hooks = ctx.provide(UsageSources, {});
  const inventories = new Map<string, SourceResult>();
  const measurements = new Map<
    string,
    { value: UsageMeasurement; loadedAt: number }
  >();
  const failures = new Map<string, string>();
  const pending = new Map<
    string,
    { force: boolean; promise: Promise<UsageMeasurement> }
  >();
  const keyOf = (pluginId: string, resourceId: string) =>
    JSON.stringify([pluginId, resourceId]);
  const fetchResource = async (
    source: UsageSource,
    resourceId: string,
    force: boolean,
  ): Promise<UsageMeasurement> => {
    const { pluginId } = source;
    const key = keyOf(pluginId, resourceId);
    const running = pending.get(key);
    if (running) {
      if (!force || running.force) return running.promise;
      await running.promise.catch(() => undefined);
      return fetchResource(source, resourceId, force);
    }
    const promise = source
      .read(
        { resourceId, refresh: force },
        AbortSignal.any([ctx.signal, AbortSignal.timeout(45_000)]),
      )
      .then((raw) => {
        const value = normalizeUsageMeasurement(raw);
        if (value.usage.status === "error") {
          failures.set(
            key,
            value.usage.message || "Usage could not be refreshed.",
          );
          return value;
        }
        measurements.set(key, { value, loadedAt: Date.now() });
        failures.delete(key);
        return value;
      })
      .finally(() => pending.delete(key));
    pending.set(key, { force, promise });
    return promise;
  };
  const readUsage = async (
    request: UsageRequest,
    signal: AbortSignal,
  ): Promise<UsageSnapshot> => {
    const [hosts, sources, catalog, config] = await Promise.all([
      ctx.hosts
        .list({ signal })
        .then((hosts) => hosts.filter((host) => host.type !== "ephemeral")),
      findSources(hooks, ctx.plugins, signal),
      ctx.providers.catalog().catch(() => []),
      ctx.system.config({ signal }).catch(() => null),
    ]);
    const providers: ProviderMetadata[] = catalog.map(
      (entry) =>
        entry.info ?? {
          id: entry.id,
          displayName: entry.displayName,
          logoUrl: entry.logoUrl,
        },
    );
    hosts.sort(
      (a, b) =>
        Number(b.id === config?.primaryHostId) -
        Number(a.id === config?.primaryHostId),
    );
    const byId = new Map(sources.map((source) => [source.pluginId, source]));
    for (const id of inventories.keys())
      if (!byId.has(id)) inventories.delete(id);
    for (let offset = 0; offset < sources.length; offset += 3) {
      await Promise.all(
        sources.slice(offset, offset + 3).map(async (source) => {
          try {
            const inventory = await source.list(
              AbortSignal.any([
                ctx.signal,
                signal,
                AbortSignal.timeout(45_000),
              ]),
            );
            inventories.set(source.pluginId, {
              pluginId: source.pluginId,
              label: inventory.label ?? null,
              resources: inventory.resources,
              error: null,
            });
          } catch {
            signal.throwIfAborted();
            const previous = inventories.get(source.pluginId);
            inventories.set(source.pluginId, {
              pluginId: source.pluginId,
              label: previous?.label ?? null,
              resources: previous?.resources ?? [],
              error: "Usage resources could not be listed.",
            });
          }
        }),
      );
    }
    const keys = new Set(
      [...inventories.values()].flatMap((source) =>
        source.resources.map((resource) => keyOf(source.pluginId, resource.id)),
      ),
    );
    for (const key of [...measurements.keys(), ...failures.keys()])
      if (!keys.has(key)) {
        measurements.delete(key);
        failures.delete(key);
      }
    const selected = [...inventories.values()].flatMap((inventory) => {
      const source = byId.get(inventory.pluginId);
      if (!source) return [];
      return inventory.resources
        .filter((resource) => {
          const machineId =
            resource.scope.kind === "shared"
              ? `source:${source.pluginId}`
              : resource.scope.hostId;
          return (
            request.providerIds.includes(resource.providerId) &&
            (request.machineIds === null ||
              request.machineIds.includes(machineId)) &&
            (resource.scope.kind === "shared" ||
              hosts.some(
                (host) =>
                  resource.scope.kind === "host" &&
                  host.id === resource.scope.hostId &&
                  host.status === "connected",
              ))
          );
        })
        .map((resource) => ({ source, resource }));
    });
    for (let offset = 0; offset < selected.length; offset += 3) {
      await Promise.all(
        selected.slice(offset, offset + 3).map(async ({ source, resource }) => {
          const key = keyOf(source.pluginId, resource.id);
          signal.throwIfAborted();
          const cached = measurements.get(key);
          if (
            !request.force &&
            cached &&
            Date.now() - cached.loadedAt < request.maxAgeMs
          )
            return;
          try {
            await fetchResource(source, resource.id, request.force);
          } catch {
            failures.set(key, "Usage could not be refreshed.");
          }
        }),
      );
    }
    const machines: UsageMachine[] = hosts.map((host) => ({
      id: host.id,
      displayName: host.name,
      status: host.status,
      providers: [],
      error: null,
    }));
    const candidates: Array<{
      source: SourceResult;
      resource: UsageResourceList["resources"][number];
      machineId: string;
    }> = [];
    for (const source of inventories.values()) {
      const hasShared =
        source.label !== null ||
        source.resources.some((resource) => resource.scope.kind === "shared");
      if (hasShared || (source.error !== null && source.resources.length === 0))
        machines.push({
          id: `source:${source.pluginId}`,
          displayName:
            source.label ??
            byId.get(source.pluginId)?.displayName ??
            source.pluginId,
          status: "connected",
          providers: [],
          error: source.error,
        });
      for (const resource of source.resources) {
        const machineId =
          resource.scope.kind === "shared"
            ? `source:${source.pluginId}`
            : resource.scope.hostId;
        candidates.push({ source, resource, machineId });
      }
    }
    for (const machine of machines) {
      const visible = selectUsageResources(
        candidates.filter((candidate) => candidate.machineId === machine.id),
        ({ source, resource }) => ({
          ...resource,
          accountKey: measurements.has(keyOf(source.pluginId, resource.id))
            ? measurements.get(keyOf(source.pluginId, resource.id))!.value
                .accountKey
            : resource.accountKey,
        }),
      );
      for (const { source, resource } of visible) {
        const key = keyOf(source.pluginId, resource.id);
        const cached = measurements.get(key);
        const provider = resourceProvider(
          resource,
          cached?.value,
          source.pluginId,
          providers,
        );
        const error = failures.get(key) ?? source.error;
        if (error !== null) {
          if (provider.usage === null)
            provider.usage = { status: "error", message: error };
          else provider.refreshError = error;
        }
        machine.providers.push(provider);
      }
    }
    const providerOrder = new Map(
      providers.map((provider, index) => [provider.id, index]),
    );
    for (const machine of machines)
      machine.providers.sort(
        (a, b) =>
          (providerOrder.get(a.providerId) ?? Number.MAX_SAFE_INTEGER) -
          (providerOrder.get(b.providerId) ?? Number.MAX_SAFE_INTEGER),
      );
    return { machines };
  };
  ctx.provide(UsageReports, {
    getUsage: (request, call) => readUsage(request, call.signal),
  });
  const markDirty = () => {
    for (const value of measurements.values()) value.loadedAt = 0;
  };
  ctx.on("threads/idle", markDirty);
  ctx.on("threads/failed", markDirty);
}
