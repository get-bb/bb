// The wire format bb servers send (v1). It is bb's own and backend-neutral:
// backends.ts maps it to whatever stores the events.
//
//   POST /api/telemetry/v1/batch
//   {
//     "v": 1,
//     "install_id": "<32 hex chars, random per install>",
//     "common": { app_version, platform, ... },   // applies to every event
//     "events": [{ "id": "<uuid>", "name": "app_started",
//                  "timestamp": "<ISO 8601>", "properties": { ... } }]
//   }

export const MAX_BODY_BYTES = 512 * 1024;
export const MAX_EVENTS = 500;
const MAX_PROPERTIES = 50;
const MAX_STRING_LENGTH = 500;
// Unsent counts can sit on a laptop that stays closed for a while.
const MAX_EVENT_AGE_MS = 45 * 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

const INSTALL_ID = /^[0-9a-f]{32}$/;
const EVENT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Lowercase snake case only. Blocks `$`-prefixed keys, so a client cannot set
// backend-reserved properties such as `$set` or `$process_person_profile`.
const NAME = /^[a-z][a-z0-9_]{0,63}$/;

export type PropertyValue = string | number | boolean | null;
export type Properties = Record<string, PropertyValue>;

export interface TelemetryEvent {
  id: string;
  name: string;
  timestamp: string;
  properties: Properties;
}

export interface TelemetryBatch {
  installId: string;
  common: Properties;
  events: TelemetryEvent[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseProperties(value: unknown): Properties | null {
  if (!isRecord(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > MAX_PROPERTIES) return null;
  const properties: Properties = {};
  for (const [key, property] of entries) {
    if (!NAME.test(key)) return null;
    if (
      property === null ||
      typeof property === "boolean" ||
      (typeof property === "number" && Number.isFinite(property)) ||
      (typeof property === "string" && property.length <= MAX_STRING_LENGTH)
    ) {
      properties[key] = property;
    } else {
      return null;
    }
  }
  return properties;
}

function parseEvent(value: unknown, nowMs: number): TelemetryEvent | null {
  if (!isRecord(value)) return null;
  const { id, name, timestamp } = value;
  if (typeof id !== "string" || !EVENT_ID.test(id)) return null;
  if (typeof name !== "string" || !NAME.test(name)) return null;
  if (typeof timestamp !== "string") return null;
  const timestampMs = Date.parse(timestamp);
  if (
    Number.isNaN(timestampMs) ||
    timestampMs < nowMs - MAX_EVENT_AGE_MS ||
    timestampMs > nowMs + MAX_CLOCK_SKEW_MS
  ) {
    return null;
  }
  const properties = parseProperties(value.properties ?? {});
  if (properties === null) return null;
  return {
    id,
    name,
    timestamp: new Date(timestampMs).toISOString(),
    properties,
  };
}

/**
 * Null when the envelope is malformed. Individual bad events are dropped so
 * one of them cannot cost the rest of the batch.
 */
export function parseBatch(
  value: unknown,
  nowMs: number,
): { batch: TelemetryBatch; dropped: number } | null {
  if (!isRecord(value) || value.v !== 1) return null;
  const { install_id: installId, events } = value;
  if (typeof installId !== "string" || !INSTALL_ID.test(installId)) {
    return null;
  }
  const common = parseProperties(value.common ?? {});
  if (common === null) return null;
  if (!Array.isArray(events) || events.length > MAX_EVENTS) return null;
  const parsed: TelemetryEvent[] = [];
  for (const event of events) {
    const result = parseEvent(event, nowMs);
    if (result !== null) parsed.push(result);
  }
  return {
    batch: { installId, common, events: parsed },
    dropped: events.length - parsed.length,
  };
}
