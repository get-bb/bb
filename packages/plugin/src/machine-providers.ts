import type { MachineDeclaration, MachineExecutor } from "./machine-types.js";
import { defineService, local } from "./contract.js";
import type { Schema } from "./schema.js";
export type { MachineExecutor } from "./machine-types.js";
export type MachineProvider<S extends Schema | undefined = undefined> =
  MachineDeclaration<S>;
export type MachineCreation<S extends Schema | undefined = Schema | undefined> =
  Parameters<MachineProvider<S>["create"]>[0];
export const MachineProviders = defineService("machines/providers", {
  register:
    local<
      <const S extends Schema | undefined = undefined>(
        provider: MachineProvider<S>,
      ) => void
    >(),
});
export const MachineBootstrap = defineService("machines/bootstrap", {
  connect:
    local<
      (
        creation: MachineCreation,
        executor: MachineExecutor,
      ) => Promise<{ hostId: string }>
    >(),
});
