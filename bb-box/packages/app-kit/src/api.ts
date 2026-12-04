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
 *
 * The API, a permission, an operation, a topic, a raw route and a schema (`s`) may each have a
 * `description`: words for whoever reads the catalog, a person or an agent finding what it can
 * call. The catalog carries them; nothing checks a value against one.
 */
import type { Infer, JsonSchema, Schema } from "./schema.ts";

type Visibility = "public" | "private";

export interface Operation<
  I = unknown,
  O = unknown,
  E extends string = string,
  P extends string = string,
> {
  readonly kind: "query" | "mutation";
  readonly description?: string;
  readonly visibility: Visibility;
  readonly permission: P;
  readonly input: Schema<I>;
  readonly output: Schema<O>;
  readonly errors: ReadonlyArray<E>;
  /** The largest input it takes, in bytes, if not the platform's 256 KB (at most 2 MB). */
  readonly maxInputBytes?: number;
}

export interface Topic<Ev = unknown, P extends string = string> {
  readonly description?: string;
  readonly visibility: Visibility;
  readonly permission: P;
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

/**
 * A permission bundle: who holds it without being given it, the members (`member`) or the
 * owner (`owner`); with `apps: true`, a backend calling as itself, with no member, holds it too
 * (docs/protocol/2-calls.md, "One backend calling another").
 */
export interface Permission {
  readonly title: string;
  readonly description?: string;
  readonly grantedTo: "member" | "owner";
  readonly apps?: boolean;
}

export interface RawRoute {
  readonly description?: string;
  readonly permission: string;
  readonly visibility?: Visibility;
}

export interface Api<
  Ops extends Record<string, Operation<any, any, any, any>> = Record<
    string,
    Operation<any, any, any, any>
  >,
  Topics extends Record<string, Topic<any, any>> = Record<
    string,
    Topic<any, any>
  >,
> {
  readonly name: string;
  /** What the API is for. */
  readonly description?: string;
  readonly permissions: Record<string, Permission>;
  readonly operations: Ops;
  readonly topics?: Topics;
  /** Raw routes by path prefix (docs/protocol/3-live.md). */
  readonly raw?: Record<string, RawRoute>;
}

export type OperationName<A extends Api> = keyof A["operations"] & string;
export type InputOf<A extends Api, K extends OperationName<A>> = Infer<
  A["operations"][K]["input"]
>;
export type OutputOf<A extends Api, K extends OperationName<A>> = Infer<
  A["operations"][K]["output"]
>;
export type ErrorOf<A extends Api, K extends OperationName<A>> =
  A["operations"][K] extends Operation<any, any, infer E> ? E : never;
export type TopicName<A extends Api> = keyof NonNullable<A["topics"]> & string;
export type EventOf<A extends Api, T extends TopicName<A>> =
  NonNullable<A["topics"]>[T] extends Topic<infer Ev, any> ? Ev : never;
/** Whether the permission `P` of `A` is held by apps calling with no member (`apps: true`). */
export type ForApps<A extends Api, P> = P extends keyof A["permissions"]
  ? A["permissions"][P] extends { readonly apps: true }
    ? true
    : false
  : false;
/** Whether operation `K` of `A` may be called by an app with no member. */
export type OperationForApps<A extends Api, K extends OperationName<A>> =
  A["operations"][K] extends Operation<any, any, any, infer P>
    ? ForApps<A, P>
    : false;
/** Whether topic `T` of `A` may be followed by an app as itself. */
export type TopicForApps<A extends Api, T extends TopicName<A>> =
  NonNullable<A["topics"]>[T] extends Topic<any, infer P>
    ? ForApps<A, P>
    : false;

interface OperationOptions<I, O, E extends string, P extends string> {
  /** What it does, for whoever reads the catalog. */
  readonly description?: string;
  readonly permission: P;
  readonly input: Schema<I>;
  readonly output: Schema<O>;
  readonly visibility?: Visibility;
  readonly errors?: ReadonlyArray<E>;
  readonly maxInputBytes?: number;
}

const operation =
  (kind: "query" | "mutation") =>
  <I, O, const E extends string = never, const P extends string = string>(
    options: OperationOptions<I, O, E, P>,
  ): Operation<I, O, E, P> => ({
    kind,
    ...(options.description === undefined
      ? {}
      : { description: options.description }),
    visibility: options.visibility ?? "public",
    permission: options.permission,
    input: options.input,
    output: options.output,
    errors: options.errors ?? [],
    ...(options.maxInputBytes === undefined
      ? {}
      : { maxInputBytes: options.maxInputBytes }),
  });

/** Reads. No side effects. */
export const query = operation("query");
/** Writes. A mutation that must land once takes a `requestId` in its input. */
export const mutation = operation("mutation");

/**
 * Something the backend publishes and frames subscribe to. Each event has a `type`, one of the
 * keys of `events`, and the fields of its schema.
 */
export const topic = <
  const Events extends Record<string, Schema<object>>,
  const P extends string = string,
>(options: {
  readonly description?: string;
  readonly permission: P;
  readonly keyed: boolean;
  readonly keys?: "any" | "own" | "ask";
  readonly events: Events;
  readonly visibility?: Visibility;
}): Topic<
  {
    [K in keyof Events & string]: { type: K } & Infer<Events[K]>;
  }[keyof Events & string],
  P
> => ({
  ...(options.description === undefined
    ? {}
    : { description: options.description }),
  visibility: options.visibility ?? "public",
  permission: options.permission,
  keyed: options.keyed,
  ...(options.keys === undefined ? {} : { keys: options.keys }),
  events: options.events,
});

export const defineApi = <const A extends Api>(api: A): A => {
  const named = [
    ...Object.entries(api.operations).map(
      ([name, op]) => [name, op.permission] as const,
    ),
    ...Object.entries(api.topics ?? {}).map(
      ([name, t]) => [`topic ${name}`, t.permission] as const,
    ),
    ...Object.entries(api.raw ?? {}).map(
      ([prefix, r]) => [`raw ${prefix}`, r.permission] as const,
    ),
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
  const json = schema.json as {
    description?: string;
    properties?: Record<string, unknown>;
    required?: string[];
  };
  return {
    ...described(json.description),
    type: "object",
    properties: { type: { const: type }, ...json.properties },
    required: ["type", ...(json.required ?? [])],
  };
};

/** A `description` to spread into the catalog, when there is one. */
const described = (description: string | undefined) =>
  description === undefined ? {} : { description };

/** The catalog the platform reads (`api.json`). */
export const catalogOf = (api: Api) => ({
  name: api.name,
  ...described(api.description),
  permissions: api.permissions,
  operations: Object.fromEntries(
    Object.entries(api.operations).map(([name, op]) => [
      name,
      {
        kind: op.kind,
        ...described(op.description),
        visibility: op.visibility,
        permission: op.permission,
        input: op.input.json as JsonSchema,
        output: op.output.json as JsonSchema,
        errors: op.errors,
        ...(op.maxInputBytes === undefined
          ? {}
          : { maxInputBytes: op.maxInputBytes }),
      },
    ]),
  ),
  topics: Object.fromEntries(
    Object.entries(api.topics ?? {}).map(([name, t]) => [
      name,
      {
        ...described(t.description),
        visibility: t.visibility,
        permission: t.permission,
        keyed: t.keyed,
        ...(t.keys === undefined ? {} : { keys: t.keys }),
        event: {
          oneOf: Object.entries(t.events).map(([type, schema]) =>
            eventShape(type, schema),
          ),
        },
      },
    ]),
  ),
  raw: Object.entries(api.raw ?? {}).map(([prefix, r]) => ({
    prefix,
    ...described(r.description),
    visibility: r.visibility ?? "public",
    permission: r.permission,
  })),
});
