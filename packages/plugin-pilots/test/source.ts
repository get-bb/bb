import { readServiceEntry, type ServiceSource } from "@bb/plugin-runtime";
import type { Definition } from "@get-bb/plugin/server";
const origin = (pluginId: string) => ({
  pluginId,
  coreNames: new Set<string>(),
  runtime: "server" as const,
});
export function source(id: string, definition: Definition): ServiceSource {
  return {
    ...readServiceEntry(definition.services, origin(id)),
    async apply(scope) {
      if (!("apply" in definition) || typeof definition.apply !== "function")
        throw Error("Missing entry");
      await definition.apply(scope);
    },
  };
}
