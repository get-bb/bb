import type { Client, Hosts, Providers } from "@get-bb/plugin";
import { HttpError } from "@get-bb/plugin/server";
import { z } from "zod";
import {
  usageMeasurementSchema,
  usagePlanSchema,
  usageWindowKindSchema,
  type UsageMeasurement,
} from "@get-bb/plugins/provider-usage";

const locatorSchema = z.tuple([z.string().min(1), z.string().min(1)]);
const metadataSchema = z.object({
  accountKey: z.string().min(1).nullable().catch(null),
  plan: usagePlanSchema.nullable().catch(null),
});
const windowMetadataSchema = z.object({
  kind: usageWindowKindSchema.catch("custom"),
  model: z.string().nullable().catch(null),
});

export function createUsageSource({
  hosts,
  providers,
}: {
  readonly hosts: Client<typeof Hosts>;
  readonly providers: Client<typeof Providers>;
}) {
  const cache = new Map<string, UsageMeasurement>();
  const pending = new Map<
    string,
    { refresh: boolean; promise: Promise<UsageMeasurement> }
  >();
  const load = async (
    resourceId: string,
    refresh: boolean,
  ): Promise<UsageMeasurement> => {
    const [hostId, providerId] = locatorSchema.parse(JSON.parse(resourceId));
    const host = await hosts.get(hostId).catch((error: unknown) => {
      if (error instanceof HttpError && error.status === 404)
        throw new Error("Usage resource no longer exists.");
      throw error;
    });
    const previous = cache.get(resourceId);
    const unavailable = (message: string) =>
      usageMeasurementSchema.parse({
        accountKey: previous?.accountKey ?? null,
        observedAt: previous?.observedAt ?? null,
        usage: {
          status: "error",
          accountEmail: null,
          planLabel: null,
          message,
        },
      });
    if (host.status === "disconnected")
      return unavailable("Machine is disconnected.");
    const available = await providers.list({
      hostId,
      capability: "usage",
    });
    if (
      !available.some(
        (provider) =>
          provider.id === providerId &&
          provider.pluginId === "provider-claude-code" &&
          provider.id === "claude-code",
      )
    )
      throw new Error("Usage resource no longer exists.");
    if (
      !refresh &&
      previous?.usage.status === "ok" &&
      previous.observedAt !== null &&
      Date.now() - previous.observedAt < 60_000
    )
      return previous;
    const promise = (async () => {
      try {
        const result = await providers.usage({
          hostId,
          providerId,
          refresh,
        });
        const usage = result[providerId];
        if (!usage) throw new Error("Provider returned no usage information.");
        const metadata = metadataSchema.parse(usage);
        const value = usageMeasurementSchema.parse({
          accountKey: metadata.accountKey,
          observedAt:
            usage.status === "ok" ? Date.now() : (previous?.observedAt ?? null),
          usage: {
            accountEmail: null,
            planLabel: null,
            ...usage,
            plan: metadata.plan,
            ...(usage.status === "ok"
              ? {
                  windows: usage.windows.map((window, index) => ({
                    ...window,
                    ...windowMetadataSchema.parse(window),
                    id: `${index}:${window.label}`,
                    cost: window.cost ?? null,
                  })),
                }
              : {}),
          },
        });
        cache.set(resourceId, value);
        return value;
      } catch {
        return unavailable("Usage could not be collected from this machine.");
      }
    })();
    return promise;
  };
  const collect = async (
    resourceId: string,
    refresh: boolean,
  ): Promise<UsageMeasurement> => {
    const running = pending.get(resourceId);
    if (running) {
      if (!refresh || running.refresh) return running.promise;
      await running.promise.catch(() => undefined);
      return collect(resourceId, refresh);
    }
    const promise = load(resourceId, refresh).finally(() =>
      pending.delete(resourceId),
    );
    pending.set(resourceId, { refresh, promise });
    return promise;
  };
  return {
    async listResources() {
      const machines = await hosts.list();
      const resources = (
        await Promise.all(
          machines.map(async (host) => {
            const available = await providers.list({
              hostId: host.id,
              capability: "usage",
            });
            return available
              .filter(
                (provider) =>
                  provider.pluginId === "provider-claude-code" &&
                  provider.id === "claude-code",
              )
              .map((provider) => {
                const id = JSON.stringify([host.id, provider.id]);
                return {
                  id,
                  accountKey: cache.get(id)?.accountKey ?? null,
                  providerId: provider.id,
                  label: provider.displayName,
                  scope: {
                    kind: "host" as const,
                    hostId: host.id,
                    hostName: host.name,
                  },
                };
              });
          }),
        )
      ).flat();
      const ids = new Set(resources.map((resource) => resource.id));
      for (const id of cache.keys()) if (!ids.has(id)) cache.delete(id);
      return { resources };
    },
    getResource: ({
      resourceId,
      refresh,
    }: {
      resourceId: string;
      refresh: boolean;
    }) => collect(resourceId, refresh),
  };
}
