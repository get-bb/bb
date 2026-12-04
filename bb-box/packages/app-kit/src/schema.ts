/**
 * Schemas in the language of docs/protocol/1-manifest.md, written in TypeScript so that the JSON
 * Schema and the TypeScript type come from one place:
 *
 *   const input = s.object({ greeting: s.string({ maxLength: 80 }), note: s.optional(s.string()) })
 *   type Input = Infer<typeof input>   // { greeting: string; note?: string }
 */

export type JsonSchema = { readonly [key: string]: unknown };

export interface Schema<T> {
  readonly json: JsonSchema;
  /** Only carries the type. */
  readonly type?: T;
}
export interface Optional<T> extends Schema<T> {
  readonly optional: true;
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

type Simplify<T> = { [K in keyof T]: T[K] } & {};
type ObjectOf<P extends Record<string, Schema<unknown>>> = Simplify<
  {
    -readonly [
      K in keyof P as P[K] extends Optional<unknown> ? never : K
    ]: Infer<P[K]>;
  } & {
    -readonly [
      K in keyof P as P[K] extends Optional<unknown> ? K : never
    ]?: Infer<P[K]>;
  }
>;

const make = <T>(json: JsonSchema): Schema<T> => ({ json });

export const s = {
  string: (limits: { minLength?: number; maxLength?: number } = {}) =>
    make<string>({ type: "string", ...limits }),
  number: (limits: { minimum?: number; maximum?: number } = {}) =>
    make<number>({ type: "number", ...limits }),
  integer: (limits: { minimum?: number; maximum?: number } = {}) =>
    make<number>({ type: "integer", ...limits }),
  boolean: () => make<boolean>({ type: "boolean" }),
  null: () => make<null>({ type: "null" }),
  literal: <const V extends string | number | boolean | null>(value: V) =>
    make<V>({ const: value }),
  enum: <const V extends ReadonlyArray<string | number>>(values: V) =>
    make<V[number]>({ enum: values }),
  array: <T>(items: Schema<T>, limits: Record<never, never> = {}) =>
    make<T[]>({ type: "array", items: items.json, ...limits }),
  object: <P extends Record<string, Schema<unknown>>>(properties: P) =>
    make<ObjectOf<P>>({
      type: "object",
      properties: Object.fromEntries(
        Object.entries(properties).map(([k, v]) => [k, v.json]),
      ),
      required: Object.entries(properties)
        .filter(([, v]) => !("optional" in v))
        .map(([k]) => k),
    }),
  oneOf: <const S extends ReadonlyArray<Schema<unknown>>>(...options: S) =>
    make<Infer<S[number]>>({ oneOf: options.map((option) => option.json) }),
  optional: <T>(schema: Schema<T>): Optional<T> => ({
    ...schema,
    optional: true,
  }),
};
