import { defineService, local } from "./contract.js";
import type { MachineInfo } from "./locations.js";
import type { Json } from "./schema.js";

export interface MachineChoice {
  id: string;
  displayName: string;
  description: string;
  icon: string;
  logoUrl: string | null;
  pluginId: string;
  inputs: Json;
  acceptsEmptyInputs: boolean;
  supportsSuspend: boolean;
}
export interface Launch {
  inputs: Json;
  key?: string;
  ownerThreadId?: string | null;
  wait?: boolean;
}
type Action = (hostId: string) => Promise<MachineInfo>;
type Receipt = { ok: true; progress: "complete" | "in-progress" };
type Removal = (hostId: string) => Promise<Receipt & { warnings: string[] }>;
export const MachineOptions = defineService("hosts/options", {
  providers: local<(signal?: AbortSignal) => Promise<MachineChoice[]>>(),
});
export const MachineProvisioning = defineService("hosts/provisioning", {
  create:
    local<
      (
        machineProviderId: string,
        input: Launch,
        signal?: AbortSignal,
      ) => Promise<MachineInfo>
    >(),
});
export const MachinePower = defineService("hosts/power", {
  suspend: local<Action>(),
  resume: local<Action>(),
  reconcile: local<Action>(),
});
export const MachineUpdates = defineService("hosts/updates", {
  retry: local<(hostId: string) => Promise<Receipt>>(),
});
export const MachineRemoval = defineService("hosts/removal", {
  delete: local<Removal>(),
  retryCleanup: local<Removal>(),
});
export const MachineForceRemoval = defineService("hosts/force", {
  forceRemove: local<Removal>(),
});
