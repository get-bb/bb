import { canonicalPluginReadInput, type JsonValue } from "@bb/domain";
import { wireInput } from "../service.js";
type Scope = {
  keyed?: boolean;
  tagsForKey?: (key: string) => readonly string[];
};
function fingerprint(value: JsonValue) {
  const text = canonicalPluginReadInput(value);
  let a = 0x811c9dc5,
    b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b);
  }
  return (a >>> 0).toString(36) + "." + (b >>> 0).toString(36);
}
export function streamKeys(input: JsonValue) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    !Array.isArray(input.keys) ||
    !input.keys.length ||
    !input.keys.every((key): key is string => typeof key === "string" && !!key)
  )
    throw new TypeError("Expected nonempty stream keys");
  return [...new Set(input.keys)];
}
export function readTag(method: string, identity: JsonValue) {
  return "read:" + method + ":" + fingerprint(identity);
}
export function readTags(method: string, scope: Scope, value: unknown) {
  const input = wireInput(value, method);
  if (!scope.keyed) return [readTag(method, input)];
  return streamKeys(input).flatMap((key) => {
    const aliases = scope.tagsForKey?.(key);
    return aliases?.length ? [...aliases] : [readTag(method, key)];
  });
}
