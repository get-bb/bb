import {
  defineRpcContract,
  PluginCliError,
  cliCommand,
  defineCli,
  type BbPluginApi,
  type MessageDispatchHookDecision,
  type PluginThreadEventName,
  experimental_sliceUtf16Head as sliceUtf16Head,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { concurrencyLimitHostContract, hostMemorySchema } from "./contract.js";
import {
  automaticHostLimit,
  MAX_LIMIT_VALUE,
  parseLimitValue,
  resolveHostLimit,
  type LimitConfiguration,
} from "./limits.js";
import { formatHostMemory, type HostMemory } from "./memory.js";

const CONFIGURATION_KEY = "configuration";
const CAPACITIES_KEY = "host-capacities";
const CONFIGURATION_CHANGED_CHANNEL = "configuration-changed";
const HOST_MEMORY_CHANGED_CHANNEL = "host-memory-changed";
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
const MEMORY_TIMEOUT_MS = 5_000;
export const MAX_REASON_LENGTH = 200;

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

const limitSchema = z.number().int().min(0).max(MAX_LIMIT_VALUE);
const hostOverrideSchema = z
  .object({
    hostId: z.string().min(1).max(256),
    limit: limitSchema,
  })
  .strict();
const configurationShape = {
  globalLimit: limitSchema.nullable(),
  hostOverrides: z.array(hostOverrideSchema).max(256),
};
const configurationSchema = z
  .object(configurationShape)
  .strict()
  .superRefine((configuration, context) => {
    const seen = new Set<string>();
    for (const override of configuration.hostOverrides) {
      if (seen.has(override.hostId)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate host override for ${override.hostId}`,
          path: ["hostOverrides"],
        });
      }
      seen.add(override.hostId);
    }
  });
const capacityRecordSchema = z
  .object({
    hostId: z.string().min(1).max(256),
    availableParallelism: z.number().int().positive(),
  })
  .strict();
const capacityRecordsSchema = z.array(capacityRecordSchema).max(256);
const hostConfigurationSchema = z
  .object({
    ...configurationShape,
    hosts: z.array(
      z
        .object({
          id: z.string().min(1),
          name: z.string(),
          status: z.enum(["connected", "disconnected"]),
          availableParallelism: z.number().int().positive().nullable(),
          automaticLimit: limitSchema,
          effectiveLimit: limitSchema,
          override: limitSchema.nullable(),
        })
        .strict(),
    ),
  })
  .strict();

const hostMemoryReadingsSchema = z
  .object({
    hosts: z.array(
      z
        .object({
          id: z.string().min(1),
          memory: hostMemorySchema.nullable(),
        })
        .strict(),
    ),
  })
  .strict();

export const concurrencyLimitRpcContract = defineRpcContract({
  getConfiguration: {
    input: z.null(),
    output: hostConfigurationSchema,
  },
  getHostMemory: {
    input: z.null(),
    output: hostMemoryReadingsSchema,
  },
  setConfiguration: {
    input: configurationSchema,
    output: hostConfigurationSchema,
  },
});

type Configuration = z.infer<typeof configurationSchema>;
type CapacityRecord = z.infer<typeof capacityRecordSchema>;
type RefreshOutcome = "settled" | "retry";

const DEFAULT_CONFIGURATION: Configuration = {
  globalLimit: null,
  hostOverrides: [],
};

const CAPACITY_FREED_EVENTS = [
  "thread.idle",
  "thread.failed",
  "thread.archived",
  "thread.deleted",
] as const satisfies readonly PluginThreadEventName[];

function normalizeConfiguration(
  configuration: LimitConfiguration,
): Configuration {
  return {
    globalLimit: configuration.globalLimit,
    hostOverrides: [...configuration.hostOverrides].sort((left, right) =>
      left.hostId.localeCompare(right.hostId),
    ),
  };
}

function waitDecision(
  limit: number,
  scopeLabel: string,
): MessageDispatchHookDecision {
  const reason = `${limit} of ${limit} running on ${scopeLabel}`;
  return {
    action: "wait",
    reason:
      reason.length <= MAX_REASON_LENGTH
        ? reason
        : `${sliceUtf16Head(reason, MAX_REASON_LENGTH - 1)}…`,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseLimitArgument(
  raw: string,
  automaticKeyword: "auto" | "unlimited",
): number | null {
  if (raw === automaticKeyword) return null;
  const value = parseLimitValue(raw);
  if (value === null) {
    throw new PluginCliError(
      `Limit must be ${automaticKeyword} or a whole number from 0 to ${MAX_LIMIT_VALUE}`,
      { code: "invalid_limit" },
    );
  }
  return value;
}

function setHostOverride(
  configuration: Configuration,
  hostId: string,
  limit: number | null,
): Configuration {
  const hostOverrides = configuration.hostOverrides.filter(
    (override) => override.hostId !== hostId,
  );
  if (limit !== null) hostOverrides.push({ hostId, limit });
  return normalizeConfiguration({
    globalLimit: configuration.globalLimit,
    hostOverrides,
  });
}

function formatHostLine(
  host: {
    name: string;
    status: "connected" | "disconnected";
    availableParallelism: number | null;
    effectiveLimit: number;
    override: number | null;
  },
  memory: HostMemory | null = null,
): string {
  const source =
    host.override === null
      ? `auto, ${host.effectiveLimit}`
      : String(host.override);
  const processors =
    host.availableParallelism === null
      ? "processors unknown"
      : `${host.availableParallelism} processors`;
  const details = [
    processors,
    ...(memory === null ? [] : [formatHostMemory(memory)]),
    host.status,
  ];
  return `${host.name}: ${source} (${details.join(", ")})`;
}

export default async function concurrencyLimitPlugin(
  bb: BbPluginApi,
): Promise<void> {
  const hostClient = bb.hosts.experimental_client({
    contract: concurrencyLimitHostContract,
  });
  const storedConfiguration = configurationSchema.safeParse(
    await bb.storage.kv.get<unknown>(CONFIGURATION_KEY),
  );
  let configuration = storedConfiguration.success
    ? normalizeConfiguration(storedConfiguration.data)
    : DEFAULT_CONFIGURATION;
  const storedCapacities = capacityRecordsSchema.safeParse(
    await bb.storage.kv.get<unknown>(CAPACITIES_KEY),
  );
  const capacities = new Map<string, number>(
    (storedCapacities.success ? storedCapacities.data : []).map((record) => [
      record.hostId,
      record.availableParallelism,
    ]),
  );

  async function readConfiguration() {
    const availableHosts = await bb.sdk.hosts.list();
    return {
      ...configuration,
      hosts: availableHosts.map(({ id, name, status }) => {
        const availableParallelism = capacities.get(id) ?? null;
        const resolved = resolveHostLimit(
          configuration,
          id,
          availableParallelism,
        );
        return {
          id,
          name,
          status,
          availableParallelism,
          automaticLimit: automaticHostLimit(availableParallelism),
          effectiveLimit: resolved.limit,
          override: resolved.mode === "override" ? resolved.limit : null,
        };
      }),
    };
  }

  const memoryReads = new Map<string, Promise<HostMemory | null>>();

  function readHostMemory(hostId: string): Promise<HostMemory | null> {
    const pending = memoryReads.get(hostId);
    if (pending !== undefined) return pending;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("timed out")),
        MEMORY_TIMEOUT_MS,
      );
    });
    const read = Promise.race([
      hostClient.call("getMemory", null, {
        hostId,
        timeoutMs: MEMORY_TIMEOUT_MS,
      }),
      deadline,
    ])
      .catch((error: unknown) => {
        bb.log.warn(
          `Could not read memory for host ${hostId}: ${errorMessage(error)}`,
        );
        return null;
      })
      .finally(() => {
        clearTimeout(timer);
        memoryReads.delete(hostId);
      });
    memoryReads.set(hostId, read);
    return read;
  }

  async function readHostMemories(
    hosts: ReadonlyArray<{ id: string; status: "connected" | "disconnected" }>,
  ): Promise<Map<string, HostMemory | null>> {
    const readings = await Promise.all(
      hosts.map(async ({ id, status }) => {
        const memory = status === "connected" ? await readHostMemory(id) : null;
        return [id, memory] as const;
      }),
    );
    return new Map(readings);
  }

  async function saveConfiguration(next: Configuration): Promise<void> {
    const normalized = normalizeConfiguration(next);
    await bb.storage.kv.set(CONFIGURATION_KEY, normalized);
    configuration = normalized;
    bb.realtime.publish(CONFIGURATION_CHANGED_CHANNEL, {});
    await bb.experimental_hooks.recheck("message.dispatch");
  }

  async function persistCapacities(): Promise<void> {
    const records: CapacityRecord[] = [...capacities]
      .map(([hostId, availableParallelism]) => ({
        hostId,
        availableParallelism,
      }))
      .sort((left, right) => left.hostId.localeCompare(right.hostId));
    await bb.storage.kv.set(CAPACITIES_KEY, records);
  }

  bb.rpc.register(concurrencyLimitRpcContract, {
    getConfiguration: readConfiguration,
    async getHostMemory() {
      const memories = await readHostMemories(await bb.sdk.hosts.list());
      return {
        hosts: [...memories].map(([id, memory]) => ({ id, memory })),
      };
    },
    async setConfiguration(next) {
      await saveConfiguration(next);
      return readConfiguration();
    },
  });

  function unknownHost(hostId: string): PluginCliError {
    return new PluginCliError(`Unknown host: ${hostId}`, {
      code: "unknown_host",
      hint: "Run `bb machine list` for the enrolled host ids.",
    });
  }

  bb.cli.register(
    defineCli({
      name: "concurrency-limit",
      summary: "Configure global and per-host thread limits",
      description:
        "A limit holds new turns in line until a running thread goes idle. The automatic host limit is one thread per available processor.",
      commands: {
        status: cliCommand({
          summary: "Show effective concurrency limits",
          options: { json: JSON_OPTION },
          async run(input) {
            const view = await readConfiguration();
            const memories = await readHostMemories(view.hosts);
            const hosts = view.hosts.map((host) => ({
              ...host,
              memory: memories.get(host.id) ?? null,
            }));
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ ...view, hosts })
                : [
                    `Overall: ${view.globalLimit === null ? "unlimited" : view.globalLimit}`,
                    "Automatic host limit: one thread per available processor",
                    ...hosts.map((host) => formatHostLine(host, host.memory)),
                  ].join("\n"),
            };
          },
        }),
        global: cliCommand({
          summary: "Show or set the overall limit",
          positionals: [
            {
              name: "limit",
              description: `unlimited, or a whole number from 0 to ${MAX_LIMIT_VALUE} (0 holds every new turn); omit it to print the current limit`,
            },
          ],
          options: { json: JSON_OPTION },
          async run(input) {
            const requested = input.positionals.limit;
            if (requested !== undefined) {
              await saveConfiguration({
                ...configuration,
                globalLimit: parseLimitArgument(requested, "unlimited"),
              });
            }
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify({ globalLimit: configuration.globalLimit })
                : configuration.globalLimit === null
                  ? "Unlimited"
                  : String(configuration.globalLimit),
            };
          },
        }),
        host: cliCommand({
          summary: "Show or set one host limit",
          positionals: [
            {
              name: "host-id",
              description: "Enrolled host id, as `bb machine list` prints it",
              required: true,
            },
            {
              name: "limit",
              description: `auto, or a whole number from 0 to ${MAX_LIMIT_VALUE} (0 holds every new turn on that host); omit it to print the host's limit`,
            },
          ],
          options: { json: JSON_OPTION },
          async run(input) {
            const hostId = input.positionals["host-id"];
            const view = await readConfiguration();
            if (!view.hosts.some((candidate) => candidate.id === hostId)) {
              throw unknownHost(hostId);
            }
            const requested = input.positionals.limit;
            if (requested !== undefined) {
              await saveConfiguration(
                setHostOverride(
                  configuration,
                  hostId,
                  parseLimitArgument(requested, "auto"),
                ),
              );
            }
            const updated = (await readConfiguration()).hosts.find(
              (candidate) => candidate.id === hostId,
            );
            if (updated === undefined) throw unknownHost(hostId);
            return {
              exitCode: 0,
              stdout: input.options.json
                ? JSON.stringify(updated)
                : formatHostLine(updated),
            };
          },
        }),
      },
    }),
  );

  let refreshAllRequested = true;
  const requestedHostIds = new Set<string>();
  const hostsAwaitingMemory = new Set<string>();
  let wakeWaiter: (() => void) | null = null;

  function requestRefresh(hostId?: string): void {
    if (hostId === undefined) refreshAllRequested = true;
    else requestedHostIds.add(hostId);
    wakeWaiter?.();
  }

  async function refreshCapacities(
    signal: AbortSignal,
    refreshAll: boolean,
    hostIds: ReadonlySet<string>,
  ): Promise<RefreshOutcome> {
    try {
      const availableHosts = await bb.sdk.hosts.list({ signal });
      let changed = false;
      if (refreshAll) {
        const availableHostIds = new Set(availableHosts.map((host) => host.id));
        for (const hostId of capacities.keys()) {
          if (!availableHostIds.has(hostId)) {
            capacities.delete(hostId);
            changed = true;
          }
        }
      }
      let retry = false;
      let reachedAwaitingHost = false;
      const targets = availableHosts.filter(
        (availableHost) =>
          availableHost.status === "connected" &&
          (refreshAll || hostIds.has(availableHost.id)),
      );
      await Promise.all(
        targets.map(async (availableHost) => {
          try {
            const result = await hostClient.call("getCapacity", null, {
              hostId: availableHost.id,
              signal,
            });
            if (hostsAwaitingMemory.delete(availableHost.id)) {
              reachedAwaitingHost = true;
            }
            if (
              capacities.get(availableHost.id) !== result.availableParallelism
            ) {
              capacities.set(availableHost.id, result.availableParallelism);
              changed = true;
            }
          } catch (error) {
            if (signal.aborted) return;
            retry = true;
            bb.log.warn(
              `Could not detect capacity for host ${availableHost.id}: ${errorMessage(error)}`,
            );
          }
        }),
      );
      if (changed) {
        await persistCapacities();
        bb.realtime.publish(CONFIGURATION_CHANGED_CHANNEL, {});
        await bb.experimental_hooks.recheck("message.dispatch");
      }
      if (reachedAwaitingHost) {
        bb.realtime.publish(HOST_MEMORY_CHANGED_CHANNEL, {});
      }
      return retry ? "retry" : "settled";
    } catch (error) {
      if (!signal.aborted) {
        bb.log.warn(
          `Could not load hosts for capacity detection: ${errorMessage(error)}`,
        );
      }
      return signal.aborted ? "settled" : "retry";
    }
  }

  function waitForRefresh(
    signal: AbortSignal,
    retryDelayMs: number | null,
  ): Promise<"requested" | "retry" | "aborted"> {
    if (signal.aborted) return Promise.resolve("aborted");
    if (refreshAllRequested || requestedHostIds.size > 0) {
      return Promise.resolve("requested");
    }
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      let settled = false;
      const finish = (reason: "requested" | "retry" | "aborted"): void => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        if (wakeWaiter === wake) wakeWaiter = null;
        signal.removeEventListener("abort", abort);
        resolve(reason);
      };
      const wake = (): void => finish("requested");
      const abort = (): void => finish("aborted");
      wakeWaiter = wake;
      signal.addEventListener("abort", abort, { once: true });
      if (retryDelayMs !== null) {
        timer = setTimeout(() => finish("retry"), retryDelayMs);
      }
    });
  }

  bb.background.service("capacity-detector", {
    async start(signal) {
      const unsubscribeHost = bb.sdk.subscribe({
        event: "host:changed",
        callback: (event) => {
          if (
            event.changes.some(
              (change) =>
                change === "host-connected" || change === "host-disconnected",
            )
          ) {
            bb.realtime.publish(CONFIGURATION_CHANGED_CHANNEL, {});
            bb.realtime.publish(HOST_MEMORY_CHANGED_CHANNEL, {});
          }
          if (event.id !== undefined) {
            if (event.changes.includes("host-disconnected")) {
              hostsAwaitingMemory.delete(event.id);
            }
            if (event.changes.includes("host-connected")) {
              hostsAwaitingMemory.add(event.id);
            }
          }
          if (event.changes.includes("host-connected"))
            requestRefresh(event.id);
        },
      });
      const unsubscribeRealtime = bb.sdk.subscribe({
        event: "realtime:connection",
        callback: (event) => {
          if (event.state === "connected" && event.reconnected)
            requestRefresh();
        },
      });
      let retryMs = RETRY_MIN_MS;
      try {
        while (!signal.aborted) {
          const refreshAll = refreshAllRequested;
          const hostIds = new Set(requestedHostIds);
          refreshAllRequested = false;
          requestedHostIds.clear();
          const outcome = await refreshCapacities(signal, refreshAll, hostIds);
          if (signal.aborted) break;
          if (refreshAllRequested || requestedHostIds.size > 0) continue;
          const wakeReason = await waitForRefresh(
            signal,
            outcome === "retry" ? retryMs : null,
          );
          if (wakeReason === "retry") {
            refreshAllRequested = true;
            retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
          } else if (outcome === "settled") {
            retryMs = RETRY_MIN_MS;
          }
        }
      } finally {
        unsubscribeRealtime();
        unsubscribeHost();
        wakeWaiter?.();
        wakeWaiter = null;
      }
    },
  });

  for (const event of CAPACITY_FREED_EVENTS) {
    bb.events.on(event, async () => {
      await bb.experimental_hooks.recheck("message.dispatch");
    });
  }

  bb.experimental_hooks.on("message.dispatch", async (context) => {
    if (
      context.attempt === "join-turn" ||
      context.thread.status === "active" ||
      context.thread.status === "starting"
    ) {
      return { action: "proceed" };
    }

    const host = context.host;
    if (configuration.globalLimit === null && host === null) {
      return { action: "proceed" };
    }
    const running = await bb.sdk.threads.listRunning();

    if (
      configuration.globalLimit !== null &&
      running.length >= configuration.globalLimit
    ) {
      return waitDecision(configuration.globalLimit, "all hosts");
    }

    if (host !== null) {
      const resolved = resolveHostLimit(
        configuration,
        host.id,
        capacities.get(host.id) ?? null,
      );
      const onHost = running.filter((thread) => thread.hostId === host.id);
      if (onHost.length >= resolved.limit) {
        const label = host.name.trim() === "" ? host.id : host.name;
        return waitDecision(resolved.limit, `host ${label}`);
      }
    }

    return { action: "proceed" };
  });
}
