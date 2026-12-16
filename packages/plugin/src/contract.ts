import type { StandardSchemaV1 } from "@standard-schema/spec";
import { describe, type Descriptor, type Schema } from "./schema.js";

export type Runtime = "server" | "app" | "host";
type Endpoint = {
  readonly user?: true;
  readonly id?: StandardSchemaV1<string, string>;
  readonly input?: Schema;
  readonly output: Schema;
};
type Decision = { readonly input: Schema; readonly output: Schema };
type Fn = (...args: never[]) => unknown;
export type Local<F extends Fn = Fn> = {
  readonly kind: "local";
  readonly signature?: F;
};
export type Slot<Props = unknown> = {
  readonly kind: "slot";
  readonly props?: Props;
  readonly options?: Schema;
};
export type Member =
  | Local
  | Slot
  | ({ readonly kind: "method" | "state" } & Endpoint)
  | { readonly kind: "event"; readonly input: Schema }
  | ({ readonly kind: "hook" } & Decision);
type Members = Readonly<Record<string, Member>>;

export function method<const T extends Endpoint>(
  definition: T,
): T & { readonly kind: "method" } {
  return Object.freeze({ ...definition, kind: "method" as const });
}
export function state<const T extends Endpoint>(
  definition: T,
): T & { readonly kind: "state" } {
  return Object.freeze({ ...definition, kind: "state" as const });
}
export function event<T extends Schema>(input: T) {
  return Object.freeze({ kind: "event" as const, input });
}
export function hook<const T extends Decision>(
  definition: T,
): T & { readonly kind: "hook" } {
  return Object.freeze({ ...definition, kind: "hook" as const });
}
export function slot<Props extends object>(): Slot<Props> {
  return Object.freeze({ kind: "slot" });
}
export function local<F extends Fn>(): Local<F> {
  return Object.freeze({ kind: "local" });
}

export interface Service<
  Id extends string = string,
  Shape extends Members = Members,
  On extends Runtime = Runtime,
> {
  readonly id: Id;
  readonly version: string;
  readonly range: string;
  readonly runtime: On;
  readonly members: Shape;
}

export function defineService<
  const Id extends string,
  const Shape extends Members,
  const On extends Runtime = "server",
>(
  id: Id,
  members: Shape,
  options?: { on?: On; version?: string; range?: string },
): Service<Id, Shape, On> {
  const runtime = options?.on ?? "server";
  const version = options?.version ?? "1.0.0";
  if (!/^[a-z][a-z0-9]*(?:[-/][a-z][a-z0-9]*)*$/u.test(id) || id.length > 128)
    throw Error("Invalid service ID: " + id);
  if (!Object.keys(members).length) throw Error("Expected service members");
  for (const [name, member] of Object.entries(members)) {
    if (
      !/^[a-z][a-zA-Z0-9]*$/u.test(name) ||
      name === "then" ||
      Object.hasOwn(Object.prototype, name)
    )
      throw Error("Invalid service member: " + name);
    if ("user" in member && member.user && runtime !== "server")
      throw Error("User calls require a server service");
    if (member.kind === "slot" && runtime !== "app")
      throw Error("Slots require an app service");
  }
  return Object.freeze({
    id,
    version,
    range: options?.range ?? "^" + version,
    runtime: runtime as On,
    members: Object.freeze({ ...members }),
  });
}

export interface ServiceDescriptor {
  id: string;
  version: string;
  runtime: Runtime;
  members: Record<
    string,
    { kind: Member["kind"]; user?: true; schema: Record<string, Descriptor> }
  >;
}

interface Requirement {
  range: string;
  contract: ServiceDescriptor;
}
type Primitive = {
  number: number;
  string: string;
  boolean: boolean;
  select: string;
};
export type Settings<Options extends readonly string[] = readonly string[]> =
  Record<
    string,
    {
      [T in keyof Primitive]: {
        readonly type: T;
        readonly label: string;
        readonly description?: string;
        readonly default?: Primitive[T];
        readonly required?: true;
        readonly restart?: true;
      } & (T extends "select"
        ? { readonly options: Options }
        : T extends "number"
          ? {
              readonly integer?: { readonly min: number; readonly max: number };
            }
          : {});
    }[keyof Primitive]
  >;
export type Values<D extends Settings> = {
  readonly [K in keyof D]:
    | (D[K] extends {
        type: "select";
        options: infer Options extends readonly string[];
      }
        ? Options[number]
        : Primitive[D[K]["type"]])
    | (D[K] extends { required: true } | { default: unknown }
        ? never
        : undefined);
};

export interface Manifest {
  settings?: Settings<string[]>;
  format: 1;
  inject: Requirement[];
  optional: Requirement[];
  provides: ServiceDescriptor[];
}

export function describeService(service: Service): ServiceDescriptor {
  const { id, version, runtime } = service;
  const members = Object.fromEntries(
    Object.entries(service.members).map(([name, member]) => {
      const schema: Record<string, ReturnType<typeof describe>> = {};
      if ("id" in member && member.id) schema.id = describe(member.id, "input");
      if ("input" in member && member.input)
        schema.input = describe(member.input, "input");
      if ("output" in member) schema.output = describe(member.output, "output");
      if (member.kind === "slot" && member.options)
        schema.options = describe(member.options, "input");
      const exposure =
        "user" in member && member.user ? { user: true as const } : {};
      return [name, { kind: member.kind, ...exposure, schema }] as const;
    }),
  );
  return { id, version, runtime, members };
}

export interface Declarations {
  readonly settings?: Settings;
  readonly inject?: readonly Service[];
  readonly optional?: readonly Service[];
  readonly provides?: readonly Service[];
}

export function describeServices({
  settings,
  inject = [],
  optional = [],
  provides = [],
}: Declarations): Manifest {
  const need = (service: Service) => ({
    contract: describeService(service),
    range: service.range,
  });
  return {
    ...(settings
      ? { settings: structuredClone(settings) as Settings<string[]> }
      : {}),
    format: 1 as const,
    inject: inject.map(need),
    optional: optional.map(need),
    provides: provides.map(describeService),
  };
}
