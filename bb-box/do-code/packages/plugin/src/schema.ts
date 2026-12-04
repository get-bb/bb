import type { TSchema } from "typebox";
import { Value } from "typebox/value";

export type Accepted<T> =
  | { ok: true; value: T }
  | { ok: false; message: string };

/** Whether a schema fills anything in: a `default` anywhere in it. Worked out once per schema. */
const fills = new WeakMap<TSchema, boolean>();
function hasDefaults(schema: TSchema): boolean {
  let known = fills.get(schema);
  if (known === undefined) {
    try {
      known = JSON.stringify(schema).includes('"default"');
    } catch {
      known = true;
    }
    fills.set(schema, known);
  }
  return known;
}

/**
 * Check a value against a schema, filling defaults. Nothing is read as another type: a number
 * where text belongs is refused. The value is copied before defaults are filled in, so that the
 * caller's is left as it was; `own` says the value is the caller's to give away (an operation's
 * result, an event's payload), and then one whose schema fills nothing is checked as it is: a
 * whole thread's state is not copied to be checked against "anything".
 */
export function accept<T = unknown>(
  schema: TSchema,
  value: unknown,
  own = false,
): Accepted<T> {
  let candidate: unknown;
  if (own && !hasDefaults(schema)) candidate = value;
  else {
    try {
      candidate = Value.Default(schema, Value.Clone(value));
    } catch {
      candidate = value;
    }
  }
  if (Value.Check(schema, candidate))
    return { ok: true, value: candidate as T };
  const [first] = Value.Errors(schema, candidate);
  if (first === undefined) return { ok: false, message: "Invalid value" };
  const path = first.instancePath.replace(/^\//, "").replaceAll("/", ".");
  return {
    ok: false,
    message: path === "" ? first.message : `${path}: ${first.message}`,
  };
}

/**
 * Read text as the number or boolean a schema wants, for input that can only arrive as text: a
 * query string or a command-line flag. The result is still checked like any other input.
 */
export function coerce(schema: TSchema, value: unknown): unknown {
  try {
    return Value.Convert(schema, Value.Clone(value));
  } catch {
    return value;
  }
}
