import type {
  StandardJSONSchemaV1,
  StandardSchemaV1,
} from "@standard-schema/spec";
import { toStandardJsonSchema } from "@valibot/to-json-schema";
import type { GenericSchema } from "valibot";

export type Schema = StandardSchemaV1;
export type Input<T extends Schema> = StandardSchemaV1.InferInput<T>;
export type Output<T extends Schema> = StandardSchemaV1.InferOutput<T>;

function isValibot(schema: Schema): schema is GenericSchema {
  return (
    schema["~standard"].vendor === "valibot" &&
    "kind" in schema &&
    schema.kind === "schema" &&
    "async" in schema &&
    !schema.async &&
    "~run" in schema
  );
}

export type Json =
  | string
  | number
  | boolean
  | null
  | Json[]
  | { [key: string]: Json };
export type Descriptor = Record<string, Json>;

function check(value: unknown): asserts value is Json {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return;
  if (typeof value !== "object") throw Error("Expected JSON schema data");
  for (const [key, child] of Object.entries(value)) {
    if (
      (key === "$ref" || key === "$dynamicRef") &&
      (typeof child !== "string" || !child.startsWith("#"))
    )
      throw Error("Service schemas require local references");
    check(child);
  }
}

export function describe(
  schema: Schema,
  direction: "input" | "output",
): Descriptor {
  const standard: StandardSchemaV1.Props & Partial<StandardJSONSchemaV1.Props> =
    schema["~standard"];
  const converter =
    standard.jsonSchema ??
    (isValibot(schema)
      ? toStandardJsonSchema(schema)["~standard"].jsonSchema
      : undefined);
  if (
    standard.version !== 1 ||
    typeof standard.validate !== "function" ||
    !converter
  )
    throw Error("Expected Standard Schema v1 with JSON Schema support");
  const data = JSON.stringify(
    converter[direction]({ target: "draft-2020-12" }),
  );
  if (!data || new TextEncoder().encode(data).byteLength > 128 * 1024)
    throw Error("Service schema must be JSON and at most 128 KiB");
  const result: unknown = JSON.parse(data);
  check(result);
  if (!result || typeof result !== "object" || Array.isArray(result))
    throw Error("Expected a JSON schema object");
  return result;
}

export async function validate(schema: Schema, value: unknown, label: string) {
  const result = await schema["~standard"].validate(value);
  if (result.issues)
    throw Error(
      label + ": " + result.issues.map((issue) => issue.message).join("; "),
    );
  return result.value;
}
