import {
  selectServiceProvider,
  type ServiceEntry,
  type ServiceChoice,
  type ServiceSelection,
} from "./service-contracts.js";
import { ServiceDependencies } from "./service-dependencies.js";

type Inputs = ReadonlyMap<string, string>;
export interface ServicePlan {
  selections: ReadonlyMap<string, ServiceSelection>;
  active: ReadonlyMap<string, Inputs>;
  waiting: ReadonlyMap<string, string>;
  dependentFirst(changed: Iterable<string>): string[];
}

interface Plannable extends ServiceEntry {
  configuration?: { readonly required?: string };
}

export function planServices(
  entries: readonly Plannable[],
  choices: ReadonlyMap<string, ServiceChoice> = new Map(),
): ServicePlan {
  const installed = new Map<string, Plannable>();
  const contracts = new Set<string>();
  for (const entry of entries) {
    if (installed.has(entry.pluginId))
      throw Error(`Duplicate installed entry: ${entry.pluginId}`);
    installed.set(entry.pluginId, entry);
    for (const contract of entry.manifest.provides) contracts.add(contract.id);
    for (const { contract } of entry.manifest.inject)
      contracts.add(contract.id);
  }

  const selections = new Map<string, ServiceSelection>();
  for (const id of [...contracts].sort())
    selections.set(id, selectServiceProvider(id, entries, choices.get(id)));

  const edges = new ServiceDependencies();
  const inputs = new Map<string, Inputs>();
  const waiting = new Map<string, string>();
  for (const id of [...installed.keys()].sort()) {
    const { provides, inject } = installed.get(id)!.manifest;
    if (
      provides.length &&
      !provides.some((contract) => {
        const choice = selections.get(contract.id)!;
        return choice.status === "selected" && choice.providerId === id;
      })
    )
      continue;
    const missing = installed.get(id)!.configuration?.required;
    if (missing) waiting.set(id, "Waiting for setting: " + missing);
    const owners = new Map<string, string>();
    inputs.set(id, owners);
    for (const { contract } of inject) {
      const selection = selections.get(contract.id)!;
      if (selection.status === "waiting") {
        if (!waiting.has(id)) waiting.set(id, selection.reason);
        continue;
      }
      owners.set(contract.id, selection.providerId);
      if (selection.providerId !== id || contract.runtime !== "host")
        edges.link(selection.providerId, id);
    }
  }

  const active = new Map<string, Inputs>();
  for (const id of [...edges.dependentFirst(inputs.keys())].reverse()) {
    const problem = waiting.get(id);
    if (problem === undefined) active.set(id, inputs.get(id)!);
    else
      for (const child of edges.direct(id))
        if (!waiting.has(child))
          waiting.set(child, `Waiting for ${id}: ${problem}`);
  }
  return {
    selections,
    waiting,
    active,
    dependentFirst(changed) {
      const affected = edges.dependentFirst(changed);
      return [...active.keys()].filter((id) => affected.has(id)).reverse();
    },
  };
}

export function serviceTransition(
  live: ServicePlan,
  draft: ServicePlan,
  reload: Iterable<string> = [],
) {
  const changed = new Set(reload);
  for (const [id, inputs] of draft.active) {
    const previous = live.active.get(id);
    if (
      !previous ||
      previous.size !== inputs.size ||
      [...inputs].some(([key, value]) => previous.get(key) !== value)
    )
      changed.add(id);
  }
  for (const id of live.active.keys())
    if (!draft.active.has(id)) changed.add(id);
  return {
    prepare: draft.dependentFirst(changed).reverse(),
    retire: live.dependentFirst(changed),
  };
}
