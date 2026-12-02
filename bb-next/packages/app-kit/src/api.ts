/**
 * Declaring an API (docs/protocol/1-manifest.md) and writing its catalog.
 *
 *   export const helloApi = defineApi({
 *     name: "app.bb.hello",
 *     permissions: { read: { title: "Read greetings", grantedTo: "member" } },
 *     operations: {
 *       whoami: query({ permission: "read", input: s.object({}), output: s.object({ name: s.string() }) }),
 *     },
 *   })
 */
import type { Infer, JsonSchema, Schema } from "./schema.ts";

export interface Operation<I = unknown, O = unknown, E extends string = string> {
  readonly kind: "query" | "mutation";
  readonly visibility: "public" | "private";
  readonly permission: string;
  readonly input: Schema<I>;
  readonly output: Schema<O>;
  readonly errors: ReadonlyArray<E>;
}

export interface Api<
  Ops extends Record<string, Operation<any, any, any>> = Record<string, Operation<any, any, any>>,
> {
  readonly name: string;
  readonly permissions: Record<
    string,
    { readonly title: string; readonly grantedTo: "member" | "owner" }
  >;
  readonly operations: Ops;
}

export type OperationName<A extends Api> = keyof A["operations"] & string;
export type InputOf<A extends Api, K extends OperationName<A>> = Infer<A["operations"][K]["input"]>;
export type OutputOf<A extends Api, K extends OperationName<A>> = Infer<
  A["operations"][K]["output"]
>;
export type ErrorOf<A extends Api, K extends OperationName<A>> =
  A["operations"][K] extends Operation<any, any, infer E> ? E : never;

interface OperationOptions<I, O, E extends string> {
  readonly permission: string;
  readonly input: Schema<I>;
  readonly output: Schema<O>;
  readonly visibility?: "public" | "private";
  readonly errors?: ReadonlyArray<E>;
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
  });

/** Reads. No side effects. */
export const query = operation("query");
/** Writes. A mutation that must land once takes a `requestId` in its input. */
export const mutation = operation("mutation");

export const defineApi = <const A extends Api>(api: A): A => {
  for (const [name, op] of Object.entries(api.operations)) {
    if (!(op.permission in api.permissions)) {
      throw new Error(
        `${api.name}: ${name} needs the permission "${op.permission}", which is not declared.`,
      );
    }
  }
  return api;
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
      },
    ]),
  ),
});
