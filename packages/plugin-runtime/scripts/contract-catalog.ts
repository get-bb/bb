import { createHash } from "node:crypto";
import { canonicalPluginReadInput, jsonObjectSchema } from "@bb/domain";
import type { PluginServiceContract } from "@bb/domain/plugin-service-contract";
import semver from "semver";
import { readServiceEntry } from "../src/service-contracts.js";

interface RecordOfService {
  id: string;
  runtime: string;
  version: string;
  range: string;
  members: Record<string, string>;
}
export type Catalog = Record<string, RecordOfService>;

export function recordService(
  contract: PluginServiceContract,
  range: string,
): RecordOfService {
  const entry = readServiceEntry(
    { format: 1, inject: [{ contract, range }], optional: [], provides: [] },
    { runtime: contract.runtime, pluginId: "catalog", coreNames: new Set() },
  );
  const { id, runtime, version, members } = entry.manifest.inject[0]!.contract;
  return {
    id,
    runtime,
    version,
    range,
    members: Object.fromEntries(
      Object.keys(members)
        .sort()
        .map((name) => {
          const member = members[name]!;
          const schema = Object.keys(member.schema).length
            ? ":" +
              createHash("sha256")
                .update(canonicalPluginReadInput(member.schema))
                .digest("base64url")
            : "";
          return [name, member.kind + (member.user ? ":user" : "") + schema];
        }),
    ),
  };
}

export function readCatalog(raw: string): Catalog {
  const data = jsonObjectSchema.parse(JSON.parse(raw));
  if (!Object.keys(data).length)
    throw Error("Expected a non-empty service catalog");
  return Object.fromEntries(
    Object.entries(data).map(([path, value]) => {
      const { id, version, range, runtime, members } =
        jsonObjectSchema.parse(value);
      if (
        typeof id !== "string" ||
        typeof version !== "string" ||
        semver.valid(version) !== version ||
        typeof runtime !== "string" ||
        !["app", "host", "server"].includes(runtime) ||
        typeof range !== "string" ||
        !semver.satisfies(version, range)
      )
        throw Error("Invalid catalog entry: " + path);
      const fields = Object.entries(jsonObjectSchema.parse(members));
      if (!fields.length) throw Error("Missing catalog members: " + path);
      return [
        path,
        {
          id,
          version,
          range,
          runtime,
          members: Object.fromEntries(
            fields.map(([name, signature]) => {
              if (typeof signature !== "string")
                throw Error("Invalid catalog member: " + path + "#" + name);
              return [name, signature];
            }),
          ),
        },
      ];
    }),
  );
}

export function compareCatalog(before: Catalog, after: Catalog) {
  const issues: string[] = [];
  for (const [path, old] of Object.entries(before)) {
    const next = after[path];
    if (!next || old.id !== next.id) {
      issues.push(
        path +
          ": keep the existing " +
          old.id +
          " export; review retirement separately",
      );
      continue;
    }
    const label =
      path + " (" + old.id + " " + old.version + " → " + next.version + "): ";
    if (semver.lt(next.version, old.version)) {
      issues.push(label + "contract version went backwards");
      continue;
    }
    if (semver.major(next.version) > semver.major(old.version)) continue;
    if (old.runtime !== next.runtime)
      issues.push(label + "runtime change requires a contract major");
    for (const [name, signature] of Object.entries(old.members)) {
      if (next.members[name] !== signature)
        issues.push(
          label + "changed or removed " + name + " requires a contract major",
        );
    }
    if (semver.minor(next.version) === semver.minor(old.version)) {
      for (const name of Object.keys(next.members)) {
        if (!Object.hasOwn(old.members, name))
          issues.push(label + "added " + name + " requires a contract minor");
      }
    }
    if (old.range !== next.range && old.version === next.version)
      issues.push(label + "requirement range changed without a version change");
  }
  return issues;
}
