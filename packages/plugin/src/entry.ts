import type { Runtime, Service } from "./contract.js";
import { contextKey } from "./contract.js";

const members = [
  "settings",
  "saveSettings",
  "onSettingsChange",
  "signal",
  "log",
  "on",
  "provide",
  "inject",
  "effect",
  "pluginId",
  "then",
];

/** Fail while the file loads, with a message that names the mistake. */
export function checkEntry(
  runtime: Runtime,
  definition: {
    readonly inject?: readonly Service[] | undefined;
    readonly optional?: readonly Service[] | undefined;
    readonly provides?: readonly unknown[] | undefined;
    readonly apply?: unknown;
  },
) {
  if (typeof definition.apply !== "function")
    throw new TypeError("definePlugin needs an apply function");
  const keys = new Map<string, string>();
  function list(name: "inject" | "optional" | "provides") {
    const services = (definition[name] ?? []) as readonly Service[];
    if (!Array.isArray(services))
      throw new TypeError(`definePlugin: ${name} is a list of services`);
    return Object.freeze(
      services.map((service) => {
        if (
          !service ||
          typeof service !== "object" ||
          typeof service.id !== "string" ||
          !service.members
        )
          throw new TypeError(
            `definePlugin: ${name} has a value that is not a service. Import the contract made with defineService.`,
          );
        return service;
      }),
    );
  }
  const inject = list("inject");
  const optional = list("optional");
  const provides = list("provides");
  for (const service of [...inject, ...optional]) {
    const key = contextKey(service.id);
    if (members.includes(key))
      throw new TypeError(
        `ctx.${key} is reserved, so "${service.id}" cannot be injected`,
      );
    const other = keys.get(key);
    if (other !== undefined)
      throw new TypeError(
        other === service.id
          ? `"${service.id}" is listed twice`
          : `"${service.id}" and "${other}" would both be ctx.${key}`,
      );
    keys.set(key, service.id);
  }
  if (runtime === "server") {
    const view = [...inject, ...optional].find(({ on }) => on === "app");
    if (view)
      throw new TypeError(
        `"${view.id}" runs in the app entry, so the server entry cannot use it`,
      );
  }
  for (const [index, service] of provides.entries()) {
    if (service.on !== runtime)
      throw new TypeError(
        `"${service.id}" runs in the ${service.on} entry, so the ${runtime} entry cannot provide it`,
      );
    if ([...inject, ...optional].some(({ id }) => id === service.id))
      throw new TypeError(
        `"${service.id}" is in provides, so this entry cannot also depend on it`,
      );
    if (provides.findIndex(({ id }) => id === service.id) !== index)
      throw new TypeError(`"${service.id}" is provided twice`);
  }
  return { inject, optional, provides };
}
