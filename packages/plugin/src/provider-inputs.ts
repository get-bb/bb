import { defineService, slot } from "./contract.js";
import type { Json } from "./schema.js";

export type InputChange =
  | { status: "ready"; value: Json }
  | { status: "blocked"; reason: string };
export interface MachineInputProps {
  value: Json;
  onChange(next: InputChange): void;
}
export interface EnvironmentInputProps extends MachineInputProps {
  projectId: string | null;
  target: { kind: "existing-host"; hostId: string } | { kind: "new-host" };
}
export const MachineInputView = defineService(
  "machines/input-view",
  {
    machineInputs: slot<MachineInputProps>(),
  },
  { on: "app" },
);
export const EnvironmentInputView = defineService(
  "environments/input-view",
  {
    environmentInputs: slot<EnvironmentInputProps>(),
  },
  { on: "app" },
);
