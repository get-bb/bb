import {
  type TelemetryBackend,
  createPostHogBackend,
  discardBackend,
} from "./backends.js";
import { handleTelemetryRequest } from "./handler.js";

export interface Env {
  TELEMETRY_BACKEND: string;
  POSTHOG_HOST: string;
  POSTHOG_PROJECT_KEY: string;
  TELEMETRY_RATE_LIMITER?: RateLimit;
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handleTelemetryRequest(request, {
      backend: backendFor(env),
      rateLimiter: env.TELEMETRY_RATE_LIMITER ?? null,
      now: () => Date.now(),
      log: (message, details) =>
        console.warn(`bb telemetry: ${message}`, details),
    });
  },
} satisfies ExportedHandler<Env>;
