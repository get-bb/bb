import { defineService, local } from "./contract.js";
import type { Schema } from "./schema.js";
import type {
  EnvironmentDeclaration,
  EnvironmentRequirements,
} from "./environment-types.js";
export type { EnvironmentRequirements } from "./environment-types.js";

export type EnvironmentProvider<
  R extends EnvironmentRequirements = EnvironmentRequirements,
  S extends Schema | undefined = undefined,
> = Omit<EnvironmentDeclaration<R, S>, "apiVersion">;

export interface EnvironmentComposition {
  id: string;
  displayName: string;
  description: string;
  icon: string;
  machineProviderId: string;
  environmentProviderId: string;
}

export const EnvironmentProviders = defineService("environments/providers", {
  register:
    local<
      <
        const R extends EnvironmentRequirements,
        const S extends Schema | undefined = undefined,
      >(
        provider: EnvironmentProvider<R, S>,
      ) => void
    >(),
  compose: local<(pair: EnvironmentComposition) => void>(),
  recheck: local<() => Promise<void>>(),
});
