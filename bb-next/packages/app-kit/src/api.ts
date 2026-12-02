/**
 * Declaring an API (docs/protocol/1-manifest.md) and writing its catalog.
 *
 *   export const helloApi = defineApi({
 *     name: "app.bb.hello",
 *     permissions: { read: { title: "Read greetings", grantedTo: "member" } },
 *     operations: {
 *       count: query({ permission: "read", input: s.object({}), output: s.object({ value: s.integer() }) }),
 *     },
 *     topics: {
 *       counter: topic({ permission: "read", keyed: false, events: { count: s.object({ value: s.integer() }) } }),
 *     },
 *     raw: { "/echo": { permission: "read", visibility: "private" } },
 *   })
 */
import type { Infer, JsonSchema, Schema } from "./schema.ts";

type Visibility = "public" | "private";

export interface Operation<I = unknown, O = unknown, E extends string = string> {
  readonly kind: "query" | "mutation";
  readonly visibility: Visibility;
  readonly permission: string;
  readonly input: Schema<I>;
  readonly output: Schema<O>;
  readonly errors: ReadonlyArray<E>;
  /** The largest input it takes, in bytes, if not the platform's 256 KB (at most 2 MB). */
  readonly maxInputBytes?: number;
}

export interface Topic<Ev = unknown> {
  readonly visibility: Visibility;
  readonly permission: string;
  readonly keyed: boolean;
  /**
   * Which keys a member may subscribe to: any (the default), only their own member id (`own`),
   * or whichever the backend says when asked (`ask`, answered by `serve`'s `maySubscribe`).
   */
  readonly keys?: "any" | "own" | "ask";
  /** The event shapes, by their `type`. */
  readonly events: Record<string, Schema<object>>;
  /** Only carries the type of an event. */
  readonly event?: Ev;
}

export interface RawRoute {
  readonly permission: string;
  readonly visibility?: Visibility;
}

export interface Api<
  Ops extends Record<string, Operation<any, any, any>> = Record<string, Operation<any, any, any>>,
  Topics extends Record<string, Topic<any>> = Record<string, Topic<any>>,
> {
  readonly name: string;
  readonly permissions: Record<
    string,
    { readonly title: string; readonly grantedTo: "member" | "owner" }
  >;
  readonly operations: Ops;
  readonly topics?: Topics;
  /** Raw routes by path prefix (docs/protocol/3-live.md). */
  readonly raw?: Record<string, RawRoute>;
}

export type OperationName<A extends Api> = keyof A["operations"] & string;
export type InputOf<A extends Api, K extends OperationName<A>> = Infer<A["operations"][K]["input"]>;
export type OutputOf<A extends Api, K extends OperationName<A>> = Infer<
  A["operations"][K]["output"]
>;
export type ErrorOf<A extends Api, K extends OperationName<A>> =
  A["operations"][K] extends Operation<any, any, infer E> ? E : never;
export type TopicName<A extends Api> = keyof NonNullable<A["topics"]> & string;
export type EventOf<A extends Api, T extends TopicName<A>> =
  NonNullable<A["topics"]>[T] extends Topic<infer Ev> ? Ev : never;

interface OperationOptions<I, O, E extends string> {
  readonly permission: string;
  readonly input: Schema<I>;
  readonly output: Schema<O>;
  readonly visibility?: Visibility;
  readonly errors?: ReadonlyArray<E>;
  readonly maxInputBytes?: number;
}

const operation =
  (kind: "query" | "mutation") =>
  <I, O, const E extends string = never>(
    options: OperationOptions<I, O, E>,
  ): Operation<I, O, E> => ({
    kind,
    visibility: options.visibility ?? "public",
    permission: options.permission,
    input: options.input,
    output: options.output,
    errors: options.errors ?? [],
    ...(options.maxInputBytes === undefined ? {} : { maxInputBytes: options.maxInputBytes }),
  });

/** Reads. No side effects. */
export const query = operation("query");
/** Writes. A mutation that must land once takes a `requestId` in its input. */
export const mutation = operation("mutation");

/**
 * Something the backend publishes and frames subscribe to. Each event has a `type`, one of the
 * keys of `events`, and the fields of its schema.
 */
export const topic = <const Events extends Record<string, Schema<object>>>(options: {
  readonly permission: string;
  readonly keyed: boolean;
  readonly keys?: "any" | "own" | "ask";
  readonly events: Events;
  readonly visibility?: Visibility;
}): Topic<
  { [K in keyof Events & string]: { type: K } & Infer<Events[K]> }[keyof Events & string]
> => ({
  visibility: options.visibility ?? "public",
  permission: options.permission,
  keyed: options.keyed,
  ...(options.keys === undefined ? {} : { keys: options.keys }),
  events: options.events,
});

export const defineApi = <const A extends Api>(api: A): A => {
  const named = [
    ...Object.entries(api.operations).map(([name, op]) => [name, op.permission] as const),
    ...Object.entries(api.topics ?? {}).map(
      ([name, t]) => [`topic ${name}`, t.permission] as const,
    ),
    ...Object.entries(api.raw ?? {}).map(([prefix, r]) => [`raw ${prefix}`, r.permission] as const),
  ];
  for (const [name, permission] of named) {
    if (!(permission in api.permissions)) {
      throw new Error(
        `${api.name}: ${name} needs the permission "${permission}", which is not declared.`,
      );
    }
  }
  return api;
};

const eventShape = (type: string, schema: Schema<object>): JsonSchema => {
  const json = schema.json as { properties?: Record<string, unknown>; required?: string[] };
  return {
    type: "object",
    properties: { type: { const: type }, ...json.properties },
    required: ["type", ...(json.required ?? [])],
  };
};

/** The catalog the platform reads (`api.json`). */
export const catalogOf = (api: Api) => ({
  name: api.name,
  permissions: api.permissions,
  operations: Object.fromEntries(
    Object.entries(api.operations).map(([name, op]) => [
      name,
      {
        kind: op.kind,
        visibility: op.visibility,
        permission: op.permission,
        input: op.input.json as JsonSchema,
        output: op.output.json as JsonSchema,
        errors: op.errors,
        ...(op.maxInputBytes === undefined ? {} : { maxInputBytes: op.maxInputBytes }),
      },
    ]),
  ),
  topics: Object.fromEntries(
    Object.entries(api.topics ?? {}).map(([name, t]) => [
      name,
      {
        visibility: t.visibility,
        permission: t.permission,
        keyed: t.keyed,
        ...(t.keys === undefined ? {} : { keys: t.keys }),
        event: {
          oneOf: Object.entries(t.events).map(([type, schema]) => eventShape(type, schema)),
        },
      },
    ]),
  ),
  raw: Object.entries(api.raw ?? {}).map(([prefix, r]) => ({
    prefix,
    visibility: r.visibility ?? "public",
    permission: r.permission,
  })),
});
