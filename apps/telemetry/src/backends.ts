import type { TelemetryBatch } from "./batch.js";

/** Coarse location from Cloudflare's view of the request; never the IP. */
export interface Location {
  countryCode: string | null;
  region: string | null;
  regionCode: string | null;
  city: string | null;
  continent: string | null;
  timezone: string | null;
}

/**
 * Where events end up. To move off PostHog, add a backend here and point
 * TELEMETRY_BACKEND at it; bb releases keep sending the same batches.
 */
export interface TelemetryBackend {
  send(batch: TelemetryBatch, location: Location): Promise<BackendResult>;
}

/** "retry" asks the bb server to keep the batch and send it again later. */
export type BackendResult = "stored" | "retry";

export interface PostHogBackendOptions {
  host: string;
  projectKey: string;
  fetch: typeof fetch;
}

export const CLICKHOUSE_ONLY_EVENTS: ReadonlySet<string> = new Set([
  "thread_created",
  "user_message_sent",
  "connect_socket_usage",
  "connect_event_socket_usage",
]);

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

function countryName(code: string): string | null {
  try {
    return regionNames.of(code) ?? null;
  } catch {
    return null;
  }
}

// PostHog's own GeoIP would look up the Worker's address, so it is switched
// off and the $geoip_* properties PostHog insights already use are filled
// from Cloudflare instead.
function postHogLocationProperties(location: Location) {
  const properties: Record<string, string | boolean> = {
    $geoip_disable: true,
  };
  if (location.countryCode !== null) {
    properties.$geoip_country_code = location.countryCode;
    const name = countryName(location.countryCode);
    if (name !== null) properties.$geoip_country_name = name;
  }
  if (location.continent !== null) {
    properties.$geoip_continent_code = location.continent;
  }
  if (location.regionCode !== null) {
    properties.$geoip_subdivision_1_code = location.regionCode;
  }
  if (location.region !== null) {
    properties.$geoip_subdivision_1_name = location.region;
  }
  if (location.city !== null) properties.$geoip_city_name = location.city;
  if (location.timezone !== null) {
    properties.$geoip_time_zone = location.timezone;
  }
  return properties;
}

export function createPostHogBackend(
  options: PostHogBackendOptions,
): TelemetryBackend {
  const url = `${options.host.replace(/\/+$/, "")}/batch/?ip=0`;
  return {
    async send(batch, location) {
      const events = batch.events.filter(
        (event) => !CLICKHOUSE_ONLY_EVENTS.has(event.name),
      );
      if (events.length === 0) return "stored";
      const locationProperties = postHogLocationProperties(location);
      const response = await options.fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          api_key: options.projectKey,
          batch: events.map((event) => ({
            event: event.name,
            distinct_id: batch.installId,
            uuid: event.id,
            timestamp: event.timestamp,
            properties: {
              ...batch.common,
              ...event.properties,
              ...locationProperties,
              // Anonymous installs: no person profiles, which PostHog bills
              // as identified events.
              $process_person_profile: false,
              $lib: "bb-telemetry",
            },
          })),
        }),
      });
      // PostHog answers 4xx only for payloads it will never accept; retrying
      // those would just repeat the failure.
      return response.status >= 500 || response.status === 429
        ? "retry"
        : "stored";
    },
  };
}

/** Accepts and discards everything, for staging and for switching off. */
export const discardBackend: TelemetryBackend = {
  send: async () => "stored",
};
