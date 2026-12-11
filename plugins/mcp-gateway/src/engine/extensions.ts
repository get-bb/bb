import type { JSONObject, JSONValue } from "@modelcontextprotocol/client";
import { z } from "zod";
import type { ConnectionNames } from "./names.js";
import { SKILLS_HANDLER } from "./skills.js";

export type JsonObject = JSONObject;

export const jsonValueSchema: z.ZodType<JSONValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);

export const jsonObjectSchema = z.record(z.string(), jsonValueSchema);

export type Extensions = Record<string, JsonObject>;

export const NO_EXTENSIONS: Extensions = {};

export type ExtensionRoute =
  | {
      kind: "every";
      list: string;
      item(entry: JsonObject, names: ConnectionNames): JsonObject;
    }
  | {
      kind: "uri" | "id";
      param: string;
      result?(result: JsonObject, names: ConnectionNames): JsonObject;
    };

export interface ExtensionMethod {
  route: ExtensionRoute;
  offered?(settings: JsonObject): boolean;
  cacheable?: boolean;
}

export interface ExtensionHandler {
  readonly id: string;
  advertise(offers: readonly JsonObject[]): JsonObject;
  forward?(client: JsonObject, server: JsonObject): JsonObject | null;
  readonly methods: Readonly<Record<string, ExtensionMethod>>;
}

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

export const tasksExtension: ExtensionHandler = {
  id: TASKS_EXTENSION,
  advertise: () => ({}),
  forward: () => null,
  methods: {},
};

export const BUILT_IN_EXTENSIONS: readonly ExtensionHandler[] = [
  SKILLS_HANDLER,
  tasksExtension,
];

export function cacheableResult(
  result: JsonObject,
  scope: "private" | "upstream",
): JsonObject {
  return {
    ...result,
    ttlMs:
      typeof result.ttlMs === "number" && result.ttlMs >= 0 ? result.ttlMs : 0,
    cacheScope:
      scope === "upstream" && result.cacheScope === "public"
        ? "public"
        : "private",
  };
}

export function extensionMethod(
  handlers: readonly ExtensionHandler[],
  method: string,
): ExtensionMethod | undefined {
  for (const handler of handlers) {
    const spec = handler.methods[method];
    if (spec !== undefined) return spec;
  }
  return undefined;
}

export function canonicalExtensions(extensions: Extensions): string {
  const sort = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sort);
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, entry]) => [key, sort(entry)]),
    );
  };
  return JSON.stringify(sort(extensions));
}

export function advertisedExtensions(
  handlers: readonly ExtensionHandler[],
  offered: readonly (Extensions | undefined)[],
): Extensions {
  const advertised: Extensions = {};
  for (const handler of handlers) {
    const offers = offered.flatMap((extensions) => {
      const settings = extensions?.[handler.id];
      return settings === undefined ? [] : [settings];
    });
    if (offers.length > 0) advertised[handler.id] = handler.advertise(offers);
  }
  return advertised;
}

export function forwardedExtensions(
  handlers: readonly ExtensionHandler[],
  client: Extensions,
  server: Extensions | undefined,
): Extensions {
  const forwarded: Extensions = {};
  for (const handler of handlers) {
    const declared = client[handler.id];
    const offered = server?.[handler.id];
    if (declared === undefined || offered === undefined) continue;
    const settings =
      handler.forward === undefined
        ? declared
        : handler.forward(declared, offered);
    if (settings !== null) forwarded[handler.id] = settings;
  }
  return forwarded;
}
