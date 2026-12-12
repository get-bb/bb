import { jsonValueSchema } from "@bb/domain";
import type { JsonValue } from "../json-value.js";
import { toStandardJsonSchema } from "@valibot/to-json-schema";
import type { GenericSchema } from "valibot";
import { z } from "zod";
import type { StandardSchemaV1 } from "../rpc-contract.js";
function isValibotSchema(schema: StandardSchemaV1): schema is GenericSchema {
  return (
    schema["~standard"].vendor === "valibot" &&
    "kind" in schema &&
    schema.kind === "schema" &&
    "type" in schema &&
    typeof schema.type === "string" &&
    "async" in schema &&
    schema.async === false &&
    "~run" in schema &&
    typeof schema["~run"] === "function"
  );
}

export function publishedSchema(
  schema: StandardSchemaV1,
  direction: "input" | "output",
  kind = "RPC",
) {
  const converter =
    schema["~standard"].jsonSchema ??
    (isValibotSchema(schema)
      ? toStandardJsonSchema(schema)["~standard"].jsonSchema
      : undefined);
  if (converter === undefined || typeof converter[direction] !== "function") {
    throw new Error(
      "discoverable " + kind + " requires Standard JSON Schema export support",
    );
  }
  const serialized = JSON.stringify(
    converter[direction]({ target: "draft-2020-12" }),
  );
  if (
    serialized === undefined ||
    new TextEncoder().encode(serialized).byteLength > 128 * 1024
  ) {
    throw new Error(
      "published " + kind + " schema must be JSON and at most 128 KiB",
    );
  }
  const result = z
    .record(z.string(), jsonValueSchema)
    .parse(JSON.parse(serialized));
  const inspect = (value: JsonValue): void => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) inspect(item);
      return;
    }
    for (const [key, item] of Object.entries(value)) {
      if (
        (key === "$ref" || key === "$dynamicRef") &&
        typeof item === "string" &&
        !item.startsWith("#")
      ) {
        throw new Error(
          "published " + kind + " schemas must use local references",
        );
      }
      inspect(item);
    }
  };
  inspect(result);
  return result;
}
