import {
  PluginCliError,
  cliCommand,
  defineCli,
  type MessageDispatchHookDecision,
  experimental_sliceUtf16Head as sliceUtf16Head,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  configurationSchema,
  limits as original,
  type ConfigurationView,
} from "bb-plugin-concurrency-limit/configuration.js";
import { concurrencyLimitHostContract } from "bb-plugin-concurrency-limit/contract.js";
import {
  automaticHostLimit,
  MAX_LIMIT_VALUE,
  parseLimitValue,
  resolveHostLimit,
  type LimitConfiguration,
} from "bb-plugin-concurrency-limit/limits.js";
import {
  call,
  cell,
  component,
  event,
  plugin,
  service,
  type Stored,
} from "./scope.js";

export const MAX_REASON_LENGTH = 200;

export const limits = service("concurrency-limit:limits", {
  configuration: cell(original.methods.configuration.output, {
    wire: "getConfiguration",
  }),
  update: call(configurationSchema, original.methods.update.output, {
    wire: "setConfiguration",
  }),
  changed: event(z.object({}).strict(), { wire: "configuration-changed" }),
});

const JSON_OPTION = {
  type: "boolean",
  description: "Emit machine-readable JSON",
} as const;

const capacityRecordSchema = z
  .object({
    hostId: z.string().min(1).max(256),
    availableParallelism: z.number().int().positive(),
  })
  .strict();
const capacityRecordsSchema = z.array(capacityRecordSchema).max(256);
type Configuration = z.infer<typeof configurationSchema>;
type CapacityRecord = z.infer<typeof capacityRecordSchema>;

const DEFAULT_CONFIGURATION: Configuration = {
  globalLimit: null,
  hostOverrides: [],
};

const CAPACITY_FREED_EVENTS = [
  "thread/idle",
  "thread/failed",
  "thread/archived",
  "thread/deleted",
] as const;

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

function formatHostLine(host: {
  name: string;
  status: "connected" | "disconnected";
  availableParallelism: number | null;
  effectiveLimit: number;
  override: number | null;
}): string {
  const source =
    host.override === null
      ? `auto, ${host.effectiveLimit}`
      : String(host.override);
  const processors =
    host.availableParallelism === null
      ? "processors unknown"
      : `${host.availableParallelism} processors`;
  return `${host.name}: ${source} (${processors}, ${host.status})`;
}

interface Shared {
  configuration: Stored<Configuration>;
  capacities: Stored<CapacityRecord[]>;
}
const capacityOf = ({ capacities }: Shared, hostId: string) =>
  capacities.getSnapshot().find((record) => record.hostId === hostId)
    ?.availableParallelism ?? null;

const gate = component({
  inject: ["threads", "message/beforeDispatch"],
  apply(ctx, shared: Shared) {
    for (const freed of CAPACITY_FREED_EVENTS)
      ctx.on(freed, () => ctx.threads.queue.recheck());

    ctx.on("message/beforeDispatch", async ({ attempt, thread, host }) => {
      const configuration = shared.configuration.getSnapshot();
      const { globalLimit } = configuration;
      if (
        attempt === "join-turn" ||
        thread.status === "active" ||
        thread.status === "starting" ||
        (globalLimit === null && host === null)
      )
        return { action: "proceed" };
      const running = await ctx.threads.listRunning();
      if (globalLimit !== null && running.length >= globalLimit)
        return waitDecision(globalLimit, "all hosts");
      if (host !== null) {
        const { limit } = resolveHostLimit(
          configuration,
          host.id,
          capacityOf(shared, host.id),
        );
        const onHost = running.filter((row) => row.hostId === host.id);
        if (onHost.length >= limit)
          return waitDecision(limit, `host ${host.name.trim() || host.id}`);
      }
      return { action: "proceed" };
    });
  },
});

const detector = component({
  inject: ["background", "logger", "hosts"],
  apply(
    ctx,
    {
      capacities,
      changed,
      detected,
    }: Shared & { changed(): Promise<void>; detected(): Promise<void> },
  ) {
    const worker = ctx.remote.host(concurrencyLimitHostContract);
    ctx.loop("capacity-detector", (attempt, wake) => {
      attempt.on("host/changed", async (event) => {
        if (event.type === "reconnected") return wake();
        if (
          !event.changes.includes("host-connected") &&
          !event.changes.includes("host-disconnected")
        )
          return;
        wake(event.id);
        await changed();
      });
      return async (due, signal) => {
        const hosts = await ctx.hosts.list({ signal });
        const known = new Set(hosts.map((host) => host.id));
        const before = capacities.getSnapshot();
        const next = new Map(
          before
            .filter((record) => due !== "all" || known.has(record.hostId))
            .map((record) => [record.hostId, record.availableParallelism]),
        );
        let settled = true;
        await Promise.all(
          hosts
            .filter(
              (host) =>
                host.status === "connected" &&
                host.lifecycle.phase === "active" &&
                (due === "all" || due.has(host.id)),
            )
            .map(async ({ id: hostId }) => {
              try {
                const { availableParallelism } = await worker.getCapacity(
                  null,
                  { hostId, signal },
                );
                next.set(hostId, availableParallelism);
              } catch (error) {
                if (signal.aborted) return;
                settled = false;
                ctx.logger.warn(
                  `Could not detect capacity for host ${hostId}: ${error instanceof Error ? error.message : String(error)}`,
                );
              }
            }),
        );
        if (
          next.size !== before.length ||
          before.some((r) => next.get(r.hostId) !== r.availableParallelism)
        ) {
          await capacities.set(
            [...next]
              .map(([hostId, availableParallelism]) => ({
                hostId,
                availableParallelism,
              }))
              .sort((left, right) => left.hostId.localeCompare(right.hostId)),
          );
          await detected();
        }
        return settled;
      };
    });
  },
});

const commands = component({
  inject: ["cli"],
  apply(
    ctx,
    {
      configuration,
      view,
      save,
    }: Shared & {
      view(): Promise<ConfigurationView>;
      save(next: Configuration): Promise<void>;
    },
  ) {
    function unknownHost(hostId: string): PluginCliError {
      return new PluginCliError(`Unknown host: ${hostId}`, {
        code: "unknown_host",
        hint: "Run `bb machine list` for the enrolled host ids.",
      });
    }

    ctx.cli.register(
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
              const current = await view();
              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify(current)
                  : [
                      `Overall: ${current.globalLimit === null ? "unlimited" : current.globalLimit}`,
                      "Automatic host limit: one thread per available processor",
                      ...current.hosts.map(formatHostLine),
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
                await save({
                  ...configuration.getSnapshot(),
                  globalLimit: parseLimitArgument(requested, "unlimited"),
                });
              }
              return {
                exitCode: 0,
                stdout: input.options.json
                  ? JSON.stringify({
                      globalLimit: configuration.getSnapshot().globalLimit,
                    })
                  : configuration.getSnapshot().globalLimit === null
                    ? "Unlimited"
                    : String(configuration.getSnapshot().globalLimit),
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
              const current = await view();
              if (!current.hosts.some((candidate) => candidate.id === hostId)) {
                throw unknownHost(hostId);
              }
              const requested = input.positionals.limit;
              if (requested !== undefined) {
                await save(
                  setHostOverride(
                    configuration.getSnapshot(),
                    hostId,
                    parseLimitArgument(requested, "auto"),
                  ),
                );
              }
              const updated = (await view()).hosts.find(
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
  },
});

export default plugin({
  inject: [
    "storage",
    "logger",
    "cli",
    "background",
    "hosts",
    "threads",
    "message/beforeDispatch",
  ],
  provides: [limits],
  async apply(ctx) {
    const shared: Shared = {
      configuration: await ctx.stored(
        "configuration",
        configurationSchema,
        DEFAULT_CONFIGURATION,
      ),
      capacities: await ctx.stored(
        "host-capacities",
        capacityRecordsSchema,
        [],
      ),
    };

    async function view(): Promise<ConfigurationView> {
      const configuration = shared.configuration.getSnapshot();
      const hosts = await ctx.hosts.list();
      return {
        ...configuration,
        hosts: hosts.map(({ id, name, status }) => {
          const availableParallelism = capacityOf(shared, id);
          const { mode, limit } = resolveHostLimit(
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
            effectiveLimit: limit,
            override: mode === "override" ? limit : null,
          };
        }),
      };
    }
    const changed = () => {
      published.refresh("configuration");
      return ctx.emit("limits/changed", {});
    };
    const detected = async () => {
      await changed();
      await ctx.threads.queue.recheck();
    };
    const save = async (next: Configuration) => {
      await shared.configuration.set(normalizeConfiguration(next));
      await detected();
    };
    const published = ctx.provide("limits", {
      configuration: { read: view },
      async update(next) {
        await save(next);
        return view();
      },
    });

    ctx.use(gate, shared);
    ctx.use(detector, { ...shared, changed, detected });
    ctx.use(commands, { ...shared, view, save });
  },
});
