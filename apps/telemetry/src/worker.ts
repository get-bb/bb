import {
  type TelemetryBackend,
  createPostHogBackend,
  discardBackend,
} from "./backends.js";
import {
  type EventStore,
  createClickHouseMirror,
  createClickHouseStore,
  drainRetryBatch,
} from "./clickhouse.js";
import { handleTelemetryRequest } from "./handler.js";

export interface Env {
  TELEMETRY_BACKEND: string;
  POSTHOG_HOST: string;
  POSTHOG_PROJECT_KEY: string;
  TELEMETRY_RATE_LIMITER?: RateLimit;
  CLICKHOUSE_URL?: string;
  CLICKHOUSE_USER?: string;
  CLICKHOUSE_PASSWORD?: string;
  CLICKHOUSE_RETRY_QUEUE?: Queue<string>;
}

function log(message: string, details: Record<string, unknown>): void {
  console.warn(`bb telemetry: ${message}`, details);
}

function backendFor(env: Env): TelemetryBackend {
  switch (env.TELEMETRY_BACKEND) {
    case "posthog":
      return createPostHogBackend({
        host: env.POSTHOG_HOST,
        projectKey: env.POSTHOG_PROJECT_KEY,
        fetch: (input, init) => fetch(input, init),
      });
    case "discard":
      return discardBackend;
    default:
      throw new Error(`unknown TELEMETRY_BACKEND ${env.TELEMETRY_BACKEND}`);
  }
}

function clickHouseStoreFor(env: Env): EventStore | null {
  if (
    env.CLICKHOUSE_URL === undefined ||
    env.CLICKHOUSE_USER === undefined ||
    env.CLICKHOUSE_PASSWORD === undefined
  ) {
    return null;
  }
  return createClickHouseStore({
    url: env.CLICKHOUSE_URL,
    user: env.CLICKHOUSE_USER,
    password: env.CLICKHOUSE_PASSWORD,
    fetch: (input, init) => fetch(input, init),
  });
}

export default {
  async fetch(
    request: Request,
    env: Env,
    context: ExecutionContext,
  ): Promise<Response> {
    const store = clickHouseStoreFor(env);
    return handleTelemetryRequest(request, {
      backend: backendFor(env),
      mirror:
        store === null
          ? null
          : createClickHouseMirror({
              store,
              retryQueue: env.CLICKHOUSE_RETRY_QUEUE ?? null,
              log,
            }),
      defer: (work) => context.waitUntil(work),
      rateLimiter: env.TELEMETRY_RATE_LIMITER ?? null,
      now: () => Date.now(),
      log,
    });
  },

  async queue(batch: MessageBatch<string>, env: Env): Promise<void> {
    const store = clickHouseStoreFor(env);
    if (store === null) {
      batch.retryAll();
      return;
    }
    await drainRetryBatch(batch, { store, log });
  },
} satisfies ExportedHandler<Env, string>;
