import type { Service } from "./contract.js";
import type { Schema, Input } from "./schema.js";

export type RefreshPath<S extends Service> = {
  [K in keyof S["members"] & string]: S["members"][K] extends { kind: "state" }
    ? | K
      | (S["members"][K] extends { id: infer Id extends Schema }
          ? `${K}/${Input<Id> & string}`
          : never)
    : never;
}[keyof S["members"] & string];

export function parseRefresh(service: Service, path: string) {
  const [name, segment, ...extra] = path.split("/");
  const member = service.members[name];
  if (
    !Object.hasOwn(service.members, name) ||
    member.kind !== "state" ||
    extra.length
  )
    throw Error("Invalid state refresh: " + path);
  if (segment === undefined) return { name };
  if (!segment || !member.id) throw Error("Unexpected state ID: " + path);
  const id = decodeURIComponent(segment);
  if (encodeURIComponent(id) !== segment)
    throw Error("Non-canonical state ID: " + path);
  validateId(member.id, id);
  return { name, id };
}

export function validateId(schema: Schema, id: unknown): asserts id is string {
  if (typeof id !== "string" || !id)
    throw Error("Expected a nonempty state ID");
  const result = schema["~standard"].validate(id);
  if ("then" in result) {
    void result.catch(() => {});
    throw Error("State IDs must validate synchronously");
  }
  if (result.issues || result.value !== id)
    throw Error("Invalid state ID: " + id);
}
