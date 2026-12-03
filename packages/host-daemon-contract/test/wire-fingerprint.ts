import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import * as z from "zod";
import * as contract from "../src/index.js";

export const FINGERPRINT_PATH = new URL(
  "../protocol-fingerprint.json",
  import.meta.url,
);

export interface RecordedFingerprint {
  protocolVersion: number;
  sha256: string;
  compatibleChanges: { sha256: string; reason: string }[];
}

function isSchema(value: unknown): value is z.ZodType {
  return typeof value === "object" && value !== null && "_zod" in value;
}

function collect(
  out: Record<string, unknown>,
  path: string,
  value: unknown,
  depth: number,
): void {
  if (isSchema(value)) {
    out[path] = z.toJSONSchema(value, {
      unrepresentable: "any",
      io: "input",
      cycles: "ref",
      reused: "inline",
    });
    return;
  }
  if (depth > 3) return;
  if (
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    out[path] = value;
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      collect(out, `${path}[${index}]`, item, depth + 1),
    );
    return;
  }
  if (
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record).sort()) {
      collect(out, `${path}.${key}`, record[key], depth + 1);
    }
  }
}

export function wireSurface(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const exports = contract as Record<string, unknown>;
  for (const key of Object.keys(exports).sort()) {
    collect(out, key, exports[key], 0);
  }
  return out;
}

export function wireFingerprint(): string {
  return createHash("sha256")
    .update(JSON.stringify(wireSurface()))
    .digest("hex");
}

export function readRecordedFingerprint(): RecordedFingerprint {
  return JSON.parse(
    readFileSync(FINGERPRINT_PATH, "utf8"),
  ) as RecordedFingerprint;
}

export function writeRecordedFingerprint(record: RecordedFingerprint): void {
  writeFileSync(FINGERPRINT_PATH, `${JSON.stringify(record, null, 2)}\n`);
}
