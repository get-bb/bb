import semver from "semver";
import {
  pluginServiceManifestSchema,
  sameServiceData,
  type PluginServiceContract,
  type PluginServiceManifest,
  type PluginServiceRequirement,
} from "@bb/domain/plugin-service-contract";

const contextNames = new Set([
  "settings",
  "signal",
  "log",
  "on",
  "provide",
  "inject",
  "effect",
  "pluginId",
  "then",
  "coreDeps",
]);

function alias(id: string) {
  return id.replace(/[-/]([a-z])/gu, (_, letter: string) =>
    letter.toUpperCase(),
  );
}

export interface ServiceOrigin {
  pluginId: string;
  runtime: PluginServiceContract["runtime"];
  coreNames: ReadonlySet<string>;
  allowedCore?: ReadonlySet<string>;
}

export interface ServiceEntry {
  pluginId: string;
  manifest: PluginServiceManifest;
}

export function readServiceEntry(
  value: unknown,
  origin: ServiceOrigin,
): ServiceEntry {
  const manifest = pluginServiceManifestSchema.parse(value);
  const names = new Map<string, string>();
  function declare(contract: PluginServiceContract) {
    const { id, version } = contract;
    if (
      contract.runtime !== "app" &&
      Object.values(contract.members).some((member) => member.kind === "slot")
    )
      throw Error("Slots require an app service: " + id);
    for (const member of Object.values(contract.members))
      if (
        member.user &&
        (contract.runtime !== "server" ||
          !["state", "method"].includes(member.kind))
      )
        throw Error(
          "Only server methods and state can be exposed to users: " + id,
        );
    const name = alias(id);
    if (contextNames.has(name) || Object.hasOwn(Object.prototype, name))
      throw Error(`Reserved Context name: ${name}`);
    const previous = names.get(name);
    if (previous)
      throw Error(
        `Conflicting service declarations: ${previous} and ${id} both use ${name}`,
      );
    names.set(name, id);
    if (semver.valid(version) !== version)
      throw Error(`Invalid contract version for ${id}: ${version}`);
  }
  for (const contract of manifest.provides) {
    declare(contract);
    if (contract.runtime !== origin.runtime)
      throw Error(`Cannot provide ${contract.id} on ${origin.runtime}`);
    const [root = ""] = contract.id.split("/");
    if (origin.coreNames.has(root) && !origin.allowedCore?.has(contract.id))
      throw Error(`Reserved core service: ${contract.id}`);
  }
  for (const { contract, range } of [
    ...manifest.inject,
    ...manifest.optional,
  ]) {
    declare(contract);
    if (!range.trim() || !semver.satisfies(contract.version, range)) {
      throw Error(
        `Invalid requirement for ${contract.id}: ${range} does not include ${contract.version}`,
      );
    }
  }
  return { pluginId: origin.pluginId, manifest };
}

export function serviceIncompatibility(
  request: PluginServiceRequirement,
  offered: PluginServiceContract,
): string | undefined {
  const { contract, range } = request;
  if (contract.id !== offered.id || contract.runtime !== offered.runtime)
    return `needs ${contract.id} on ${contract.runtime}, found ${offered.id} on ${offered.runtime}`;
  if (
    semver.major(contract.version) !== semver.major(offered.version) ||
    !semver.satisfies(offered.version, range)
  )
    return `needs ${contract.id} ${range}, found ${offered.version}`;
  for (const [name, member] of Object.entries(contract.members)) {
    if (!sameServiceData(member, offered.members[name]))
      return `incompatible member ${contract.id}/${name}`;
  }
  if (
    contract.version === offered.version &&
    Object.keys(contract.members).length !== Object.keys(offered.members).length
  )
    return `conflicting declarations for ${contract.id} ${contract.version}`;
  return undefined;
}

export interface ServiceChoice {
  selected?: string;
  defaultProvider?: string;
}

export type ServiceSelection =
  | { status: "selected"; providerId: string; standby: string[] }
  | { status: "waiting"; reason: string };

export function selectServiceProvider(
  id: string,
  entries: readonly ServiceEntry[],
  choice: ServiceChoice = {},
): ServiceSelection {
  const requests = entries.flatMap(({ manifest }) =>
    manifest.inject.filter((request) => request.contract.id === id),
  );
  const offers = new Map<string, PluginServiceContract>();
  const versions = new Map<string, PluginServiceContract>();
  for (const { pluginId, manifest } of entries) {
    const contract = manifest.provides.find((service) => service.id === id);
    if (!contract) continue;
    if (offers.has(pluginId))
      throw Error(`Duplicate installed provider for ${id}: ${pluginId}`);
    const prior = versions.get(contract.version);
    if (prior && !sameServiceData(prior, contract))
      throw Error(`Conflicting declarations for ${id} ${contract.version}`);
    versions.set(contract.version, contract);
    offers.set(pluginId, contract);
  }
  const eligible: string[] = [];
  const failures = new Map<string, string>();
  for (const [pluginId, offered] of offers) {
    const problems = requests
      .map((request) => serviceIncompatibility(request, offered))
      .filter((problem) => problem !== undefined)
      .sort();
    if (problems.length) failures.set(pluginId, problems.join("; "));
    else eligible.push(pluginId);
  }
  eligible.sort();
  const preferred = choice.selected ?? choice.defaultProvider;
  if (choice.selected !== undefined && !eligible.includes(choice.selected)) {
    return {
      status: "waiting",
      reason:
        failures.get(choice.selected) ??
        `Missing selected provider for ${id}: ${choice.selected}`,
    };
  }
  const providerId =
    preferred !== undefined && eligible.includes(preferred)
      ? preferred
      : eligible.length === 1
        ? eligible[0]
        : undefined;
  if (providerId !== undefined)
    return {
      status: "selected",
      providerId,
      standby: eligible.filter((other) => other !== providerId),
    };
  if (eligible.length > 1)
    return {
      status: "waiting",
      reason: `Choose a provider for ${id}: ${eligible.join(", ")}`,
    };
  return {
    status: "waiting",
    reason: failures.size
      ? [...failures]
          .map(([owner, problem]) => `${owner}: ${problem}`)
          .sort()
          .join("; ")
      : `Missing service: ${id}`,
  };
}
