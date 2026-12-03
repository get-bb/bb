import type { Location, TelemetryBackend } from "./backends.js";
import { MAX_BODY_BYTES, parseBatch } from "./batch.js";
import type { EventMirror } from "./clickhouse.js";

export const BATCH_PATH = "/api/telemetry/v1/batch";

export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface HandlerDeps {
  backend: TelemetryBackend;
  mirror: EventMirror | null;
  defer: (work: Promise<void>) => void;
  rateLimiter: RateLimiter | null;
  now: () => number;
  log: (message: string, details: Record<string, unknown>) => void;
}

function text(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

type CloudflareProperties = {
  country?: unknown;
  region?: unknown;
  regionCode?: unknown;
  city?: unknown;
  continent?: unknown;
  timezone?: unknown;
};

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function locationFromRequest(request: Request): Location {
  const cf = (request as { cf?: CloudflareProperties }).cf ?? {};
  const country = stringOrNull(cf.country);
  return {
    // XX is unknown and T1 is Tor in Cloudflare's country codes.
    countryCode: country === "XX" || country === "T1" ? null : country,
    region: stringOrNull(cf.region),
    regionCode: stringOrNull(cf.regionCode),
    city: stringOrNull(cf.city),
    continent: stringOrNull(cf.continent),
    timezone: stringOrNull(cf.timezone),
  };
}

export async function handleTelemetryRequest(
  request: Request,
  deps: HandlerDeps,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname !== BATCH_PATH) return text(404, "not found");
  if (request.method !== "POST") return text(405, "method not allowed");

  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (declaredLength > MAX_BODY_BYTES) return text(413, "batch too large");
  const body = await request.text();
  if (body.length > MAX_BODY_BYTES) return text(413, "batch too large");

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return text(400, "invalid json");
  }
  const parsed = parseBatch(json, deps.now());
  if (parsed === null) return text(400, "invalid batch");
  const { batch, dropped } = parsed;
  if (dropped > 0) {
    deps.log("dropped invalid telemetry events", { dropped });
  }

  if (deps.rateLimiter !== null) {
    const { success } = await deps.rateLimiter.limit({ key: batch.installId });
    if (!success) return text(429, "slow down");
  }

  const location = locationFromRequest(request);
  try {
    const result = await deps.backend.send(batch, location);
    if (result === "retry") return text(503, "backend unavailable");
  } catch (error) {
    deps.log("telemetry backend failed", { error: String(error) });
    return text(503, "backend unavailable");
  }
  if (deps.mirror !== null) deps.defer(deps.mirror.write(batch, location));
  return new Response(null, { status: 204 });
}
