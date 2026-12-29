import type {
  MachineExecutor,
  MachineValidateDecision,
  ServerAccessRouteKind,
  MachineProviderAvailability,
  MachineProviderProgress,
  MachineProviderResource,
} from "@get-bb/plugin";
import type { StandardSchemaV1 } from "@get-bb/plugin/ui";

export interface SandboxOperationContext {
  report: MachineProviderProgress;
  signal: AbortSignal;
}

export interface SandboxCheckpointContext<
  Resource extends MachineProviderResource,
> extends SandboxOperationContext {
  checkpoint(resource: Resource): Promise<void>;
}

export interface SandboxCreateContext<
  Inputs,
  Resource extends MachineProviderResource,
> extends SandboxCheckpointContext<Resource> {
  key: string;
  attempt: number;
  inputs: Inputs;
}

export interface SandboxLifecycleContext<
  Resource extends MachineProviderResource,
> extends SandboxCheckpointContext<Resource> {
  hostId: string;
  resource: Resource;
}

export interface SandboxResourceContext<
  Resource extends MachineProviderResource,
> extends SandboxOperationContext {
  hostId: string;
  resource: Resource;
}

export interface SandboxBackendDefinition<Inputs> {
  id: string;
  displayName: string;
  description: string;
  environmentDescription: string;
  runtimeName: string;
  icon: string;
  ephemeral: boolean;
  reachableServerRouteKinds: readonly ServerAccessRouteKind[];
  inputs: StandardSchemaV1<unknown, Inputs>;
}

export interface SandboxBackend<
  Inputs,
  Resource extends MachineProviderResource,
> {
  definition: SandboxBackendDefinition<Inputs>;
  parseInputs(value: unknown): Inputs;
  parseResource(value: MachineProviderResource): Resource;
  allocationKey(resource: Resource): string;
  availability(): Promise<MachineProviderAvailability>;
  validate(inputs: Inputs): Promise<MachineValidateDecision>;
  create(
    context: SandboxCreateContext<Inputs, Resource>,
  ): Promise<{ resource: Resource; executor: MachineExecutor }>;
  reconcileCleanup(
    context: SandboxOperationContext & { key: string },
  ): Promise<void>;
  suspend(context: SandboxLifecycleContext<Resource>): Promise<Resource>;
  resume(
    context: SandboxLifecycleContext<Resource>,
  ): Promise<{ resource: Resource; executor: MachineExecutor }>;
  remove(context: SandboxResourceContext<Resource>): Promise<void>;
  displayName(context: { hostId: string; resource: Resource }): string;
  close(): void | Promise<void>;
}
