import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { release } from "node:os";
import type { AppInstall } from "@bb/config/app-install";
import { DEFAULTS } from "@bb/config/defaults";
import type { ServerConfig } from "@bb/config/server";
import { readOrCreateSecretFile } from "@bb/secret-storage";
import type { AppSurface, RequestAppSurface } from "@bb/config/app-surface";
import type { RecordTelemetryEventRequest } from "@bb/server-contract";
import type { ServerLogger } from "../../types.js";
import type { EventBatchUsage } from "./event-batch-usage.js";
import {
  TelemetryOutbox,
  type TelemetryPropertyValue,
  type TelemetryWireEvent,
} from "./telemetry-outbox.js";

const DEFAULT_FLUSH_INTERVAL_MS = 60_000;
const SEND_TIMEOUT_MS = 10_000;
const SHUTDOWN_FLUSH_TIMEOUT_MS = 3_000;
const MAX_BATCHES_PER_FLUSH = 10;
// v2: the ID kept in `telemetry-id` was sent by releases before 0.50.1
// without `$process_person_profile: false`, so PostHog holds a person profile
// for it and bills every later event from it as an identified event, flag or
// not. A fresh ID has no profile, so its events stay anonymous.
const TELEMETRY_ID_FILE_NAME = "telemetry-id-v2";

export type TelemetryAccessRoute = "connect" | "direct" | "loopback";

const telemetryRequestStorage = new AsyncLocalStorage<{
  appSurface: RequestAppSurface;
  accessRoute: TelemetryAccessRoute | null;
}>();

export type TelemetryInitiator =
  | "user"
  | "agent"
  | "automation"
  | "plugin"
  | "system";

export type TelemetryEvent =
  | { name: "app_started" }
  | { name: "telemetry_disabled" }
  | {
      name: "plugin_installed";
      properties: {
        plugin_id: string | null;
        provenance: "builtin" | "catalog" | "direct";
        marketplace: string | null;
        source_kind: "builtin" | "git" | "npm" | "path";
        is_fresh_install: boolean;
        entry_id: string | null;
      };
    }
  | { name: "plugin_use"; properties: { plugin_id: string } }
  | {
      name: "recommendation";
      properties: {
        resource_type: "plugin";
        resource_id: string;
        recommendation_id: string;
        action: "used";
      };
    }
  | { name: "connect_event_socket_usage"; properties: EventBatchUsage }
  | RecordTelemetryEventRequest;

export type TelemetryMessageSource =
  | "thread_create"
  | "thread_send"
  | "queued_message";

/**
 * Threads and messages are recorded twice. They are counted, and the counts go
 * out as one `usage_counts` event per day, provider and initiator. Each one is
 * also queued as its own `thread_created` or `user_message_sent` event, which
 * the telemetry endpoint keeps out of the counted backend.
 */
export type TelemetryCounter =
  | {
      name: "thread_created";
      provider: string;
      initiator?: TelemetryInitiator;
      isChildThread: boolean;
    }
  | {
      name: "message_sent";
      provider: string;
      initiator?: TelemetryInitiator;
      isChildThread: boolean;
      messageSource: TelemetryMessageSource;
    };

/**
 * bb's own telemetry interface. Events and counts are batched and sent to the
 * bb telemetry endpoint (`BB_TELEMETRY_URL`, a Cloudflare Worker), which
 * forwards them to the analytics backend; the backend can change there
 * without an app release.
 */
export interface TelemetryService {
  capture(event: TelemetryEvent): void;
  count(counter: TelemetryCounter): void;
  setEnabled(enabled: boolean): void;
  isEnabled(): boolean;
  /** Sends queued events and the counts of finished days. */
  flush(): Promise<void>;
  /** Sends everything, today's counts included, and stops the timer. */
  stop(): Promise<void>;
}

interface CreateTelemetryServiceArgs {
  url: string;
  appInstall: AppInstall | null;
  appSurface: AppSurface;
  appVersion: string;
  dataDir: string;
  enabled: boolean;
  telemetryEnabled: boolean;
  logger: ServerLogger;
  fetch?: typeof fetch;
  now?: () => Date;
  flushIntervalMs?: number;
}

const noopTelemetryService: TelemetryService = {
  isEnabled: () => false,
  capture: () => {},
  count: () => {},
  setEnabled: () => {},
  flush: async () => {},
  stop: async () => {},
};

export function createNoopTelemetryService(): TelemetryService {
  return noopTelemetryService;
}

export function appInstallFromServerConfig(
  config: Pick<
    ServerConfig,
    "BB_APP_INSTALL_KIND" | "BB_APP_SOURCE_COMMIT" | "BB_APP_SOURCE_ORIGIN"
  >,
): AppInstall | null {
  switch (config.BB_APP_INSTALL_KIND) {
    case undefined:
      return null;
    case "desktop":
    case "npm":
      return { kind: config.BB_APP_INSTALL_KIND };
    case "source":
      if (
        config.BB_APP_SOURCE_ORIGIN === "official" &&
        config.BB_APP_SOURCE_COMMIT !== undefined
      ) {
        return {
          commit: config.BB_APP_SOURCE_COMMIT,
          kind: "source",
          origin: "official",
        };
      }
      return {
        kind: "source",
        origin: config.BB_APP_SOURCE_ORIGIN === "fork" ? "fork" : "none",
      };
  }
}

function appInstallProperties(install: AppInstall | null) {
  if (install === null) return { install_kind: "unmanaged" };
  if (install.kind !== "source") return { install_kind: install.kind };
  return { install_kind: "source", source_origin: install.origin };
}

export function runWithTelemetryRequest<T>(
  request: {
    appSurface: RequestAppSurface;
    accessRoute: TelemetryAccessRoute | null;
  },
  callback: () => T,
): T {
  return telemetryRequestStorage.run(request, callback);
}

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export async function createTelemetryService(
  args: CreateTelemetryServiceArgs,
): Promise<TelemetryService> {
  if (
    !args.enabled ||
    args.url.length === 0 ||
    args.appVersion === DEFAULTS.appVersion
  ) {
    return noopTelemetryService;
  }
  const distinctId = await readOrCreateSecretFile({
    bytes: 16,
    dataDir: args.dataDir,
    encoding: "hex",
    fileName: TELEMETRY_ID_FILE_NAME,
  });
  const fetchImpl = args.fetch ?? fetch;
  const now = args.now ?? (() => new Date());
  const outbox = await TelemetryOutbox.load(args.dataDir);
  let telemetryEnabled = args.telemetryEnabled;
  if (!telemetryEnabled) {
    outbox.clear();
  }
  const osRelease = release();
  const commonProperties = {
    ...appInstallProperties(args.appInstall),
    app_version: args.appVersion,
    arch: process.arch,
    is_wsl:
      process.platform === "linux" &&
      osRelease.toLowerCase().includes("microsoft"),
    node_version: process.version,
    os_release: osRelease,
    platform: process.platform,
  };

  // "sent" also covers a batch the endpoint rejected for good (400, 413),
  // which would otherwise block the outbox forever.
  async function send(events: TelemetryWireEvent[]): Promise<"sent" | "retry"> {
    try {
      const response = await fetchImpl(args.url, {
        body: JSON.stringify({
          v: 1,
          install_id: distinctId,
          common: commonProperties,
          events,
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      if (response.ok) return "sent";
      args.logger.debug(
        { status: response.status, events: events.length },
        "Telemetry batch rejected",
      );
      // 404 means the endpoint is missing (not deployed yet, or moved), not
      // that the batch is bad, so it is kept like a server error.
      const retryable = [404, 408, 429];
      return response.status >= 400 &&
        response.status < 500 &&
        !retryable.includes(response.status)
        ? "sent"
        : "retry";
    } catch (error) {
      args.logger.debug(
        { err: error, events: events.length },
        "Telemetry batch send failed",
      );
      return "retry";
    }
  }

  // Flushes run one at a time so a batch is never sent twice concurrently.
  let chain: Promise<void> = Promise.resolve();
  function serialize(task: () => Promise<void>): Promise<void> {
    const run = chain.then(task).catch((error: unknown) => {
      args.logger.debug({ err: error }, "Telemetry flush failed");
    });
    chain = run;
    return run;
  }

  async function drain(includeToday: boolean): Promise<void> {
    for (let index = 0; index < MAX_BATCHES_PER_FLUSH; index += 1) {
      const batch = outbox.takeBatch(includeToday ? null : utcDay(now()));
      if (batch === null) break;
      // On disk before it leaves, so a crash mid-send resends the same ids.
      await outbox.persist();
      if ((await send(batch)) === "retry") break;
      outbox.settleInflight();
    }
    await outbox.persist();
  }

  function enqueue(
    name: string,
    properties: Record<string, TelemetryPropertyValue>,
  ): void {
    const request = telemetryRequestStorage.getStore();
    outbox.enqueue({
      id: randomUUID(),
      name,
      timestamp: now().toISOString(),
      properties: {
        ...properties,
        app_surface: request?.appSurface ?? args.appSurface,
        ...(request?.accessRoute ? { access_route: request.accessRoute } : {}),
      },
    });
  }

  const timer = setInterval(() => {
    if (telemetryEnabled) void serialize(() => drain(false));
  }, args.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS);
  timer.unref();

  return {
    isEnabled: () => telemetryEnabled,
    setEnabled(enabled: boolean): void {
      const wasEnabled = telemetryEnabled;
      telemetryEnabled = enabled;
      if (wasEnabled && !enabled) {
        // Send what was recorded while enabled (including
        // telemetry_disabled), then keep nothing.
        void serialize(async () => {
          await drain(true);
          outbox.clear();
          await outbox.persist();
        });
      }
    },
    capture(event: TelemetryEvent): void {
      if (!telemetryEnabled) return;
      // Every event's properties are flat strings, numbers and booleans.
      enqueue(
        event.name,
        ("properties" in event ? { ...event.properties } : {}) as Record<
          string,
          TelemetryPropertyValue
        >,
      );
    },
    count(counter: TelemetryCounter): void {
      if (!telemetryEnabled) return;
      outbox.count({
        day: utcDay(now()),
        provider: counter.provider,
        initiator: counter.initiator ?? null,
        field:
          counter.name === "thread_created"
            ? "threads_created"
            : "messages_sent",
      });
      const properties = {
        provider: counter.provider,
        ...(counter.initiator === undefined
          ? {}
          : { initiator: counter.initiator }),
        is_child_thread: counter.isChildThread,
      };
      if (counter.name === "thread_created") {
        enqueue("thread_created", properties);
      } else {
        enqueue("user_message_sent", {
          ...properties,
          message_source: counter.messageSource,
        });
      }
    },
    flush(): Promise<void> {
      if (!telemetryEnabled) return Promise.resolve();
      return serialize(() => drain(false));
    },
    async stop(): Promise<void> {
      clearInterval(timer);
      if (!telemetryEnabled) return;
      const flushed = serialize(() => drain(true));
      await Promise.race([
        flushed,
        new Promise<void>((resolve) => {
          setTimeout(resolve, SHUTDOWN_FLUSH_TIMEOUT_MS).unref();
        }),
      ]);
      // Whatever did not go out stays on disk for the next start.
      await outbox.persist().catch(() => undefined);
    },
  };
}
