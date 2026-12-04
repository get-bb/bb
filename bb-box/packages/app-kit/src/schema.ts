/**
 * Schemas in the language of docs/protocol/1-manifest.md, written in TypeScript so that the JSON
 * Schema and the TypeScript type come from one place:
 *
 *   const input = s.object({ greeting: s.string({ maxLength: 80 }), note: s.optional(s.string()) })
 *   type Input = Infer<typeof input>   // { greeting: string; note?: string }
 *
 * Each takes a `description` (`s.string({ maxLength: 80, description: "Shown above the list" })`,
 * `s.object({...}, { description })`; `s.describe(schema, words)` for any other).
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

/** Words for whoever reads the schema: kept in the catalog, never checked against a value. */
interface Described {
  readonly description?: string;
}
const words = (options: Described) =>
  options.description === undefined ? {} : { description: options.description };

export const s = {
  string: (
    options: { minLength?: number; maxLength?: number } & Described = {},
  ) => make<string>({ type: "string", ...options }),
  number: (options: { minimum?: number; maximum?: number } & Described = {}) =>
    make<number>({ type: "number", ...options }),
  integer: (options: { minimum?: number; maximum?: number } & Described = {}) =>
    make<number>({ type: "integer", ...options }),
  boolean: (options: Described = {}) =>
    make<boolean>({ type: "boolean", ...words(options) }),
  null: (options: Described = {}) =>
    make<null>({ type: "null", ...words(options) }),
  literal: <const V extends string | number | boolean | null>(
    value: V,
    options: Described = {},
  ) => make<V>({ const: value, ...words(options) }),
  enum: <const V extends ReadonlyArray<string | number>>(
    values: V,
    options: Described = {},
  ) => make<V[number]>({ enum: values, ...words(options) }),
  array: <T>(items: Schema<T>, options: Described = {}) =>
    make<T[]>({ type: "array", items: items.json, ...words(options) }),
  object: <P extends Record<string, Schema<unknown>>>(
    properties: P,
    options: Described = {},
  ) =>
    make<ObjectOf<P>>({
      type: "object",
      ...words(options),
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
  /** The same schema with a description: for one that takes none of its own (a `oneOf`). */
  describe: <S extends Schema<unknown>>(schema: S, description: string): S => ({
    ...schema,
    json: { ...schema.json, description },
  }),
};
