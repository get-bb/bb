import { createHash } from "node:crypto";

export const NAME_SEPARATOR = "__";

export const EXPOSED_NAME_MAX_LENGTH = 64;

const SAFE_NAME = /^[A-Za-z0-9_-]+$/u;

export function exposedToolName(slug: string, tool: string): string {
  const plain = `${slug}${NAME_SEPARATOR}${tool}`;
  if (plain.length <= EXPOSED_NAME_MAX_LENGTH && SAFE_NAME.test(tool)) {
    return plain;
  }
  const hash = createHash("sha256").update(tool).digest("hex").slice(0, 6);
  const cleaned = tool.replace(/[^A-Za-z0-9_-]+/gu, "_");
  const room =
    EXPOSED_NAME_MAX_LENGTH -
    slug.length -
    NAME_SEPARATOR.length -
    hash.length -
    1;
  return `${slug}${NAME_SEPARATOR}${cleaned.slice(0, Math.max(room, 1))}_${hash}`;
}

export function slugOfExposedName(name: string): string | null {
  const at = name.indexOf(NAME_SEPARATOR);
  return at <= 0 ? null : name.slice(0, at);
}
