import type {
  JsonValue,
  PluginMachineValidateDecision,
  ServerAccessRouteKind,
  StandardSchemaV1,
  StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk";

export type PluginMachineProviderResource = Exclude<JsonValue, null>;

export type PluginMachineProviderInputsSchema = StandardSchemaV1 | undefined;
type InputsValue<S> = S extends StandardSchemaV1
  ? StandardSchemaV1InferOutput<S>
  : null;
export interface PluginMachineProviderProgress {
  step(text: string): void;
  log(text: string): void;
}

export type PluginMachineProviderAvailability =
  | { status: "available" }
  | { status: "setup-required"; message: string }
  | { status: "unavailable"; message: string };

export type PluginMachineProviderValidateContext<
  S extends PluginMachineProviderInputsSchema =
    PluginMachineProviderInputsSchema,
> = {
  inputs: InputsValue<S>;
};

export interface PluginMachineProviderLifecycleContext {
  checkpoint(resource: PluginMachineProviderResource): Promise<void>;
  report: PluginMachineProviderProgress;
  signal: AbortSignal;
}

export type PluginMachineProviderCreateContext<
  S extends PluginMachineProviderInputsSchema =
    PluginMachineProviderInputsSchema,
> = PluginMachineProviderValidateContext<S> &
  PluginMachineProviderLifecycleContext & {
    key: string;
    attempt: number;
  };

export type PluginMachineProviderCreateResult =
  | { status: "created"; name: string; resource: PluginMachineProviderResource }
  | { status: "failed"; message: string };

type PluginMachineProviderResourceLifecycleContext =
  PluginMachineProviderLifecycleContext & {
    hostId: string;
    resource: PluginMachineProviderResource;
  };

type PluginMachineProviderRemoveContext = Omit<
  PluginMachineProviderResourceLifecycleContext,
  "checkpoint"
>;

export interface PluginMachineProviderResourceResult {
  resource: PluginMachineProviderResource;
}

export type PluginMachineProviderRemoveResult =
  | { status: "removed" }
  | { status: "failed"; message: string };

export interface PluginMachineProviderDefinition<
  S extends PluginMachineProviderInputsSchema =
    PluginMachineProviderInputsSchema,
> {
  id: string;
  displayName: string;
  /** One line telling a user what choosing this provider gets them, shown wherever a machine is added. */
  description: string;
  /** Provider glyph, declared icon, or plugin-relative icon path. */
  icon: string;
  ephemeral?: boolean;
  /**
   * Server route kinds this provider's machines can reach, such as `["relay", "custom"]` for cloud sandboxes
   * outside your network and tailnet. bb picks a new machine's server address from these kinds only, in the
   * user's route order. Omit when the machines can reach every kind.
   */
  reachableServerRouteKinds?: readonly ServerAccessRouteKind[];
  /** Persisted and readable by every plugin. Store secret references, never secrets. */
  inputs?: S;
  availability?():
    | PluginMachineProviderAvailability
    | Promise<PluginMachineProviderAvailability>;
  validate?(
    context: PluginMachineProviderValidateContext<S>,
  ): PluginMachineValidateDecision | Promise<PluginMachineValidateDecision>;
  create(
    context: PluginMachineProviderCreateContext<S>,
  ): Promise<PluginMachineProviderCreateResult>;
  /** Reconcile and remove an uncertain allocation by durable key without creating or bootstrapping. Return failed while allocation intent remains unresolved. */
  reconcileCleanup(context: {
    key: string;
    report: PluginMachineProviderProgress;
    signal: AbortSignal;
  }): Promise<PluginMachineProviderRemoveResult>;
  /** Idempotent: preserve saved state when compute is already stopped; save and stop any remaining compute, including during reconciliation of a suspended machine. */
  suspend?(
    context: PluginMachineProviderResourceLifecycleContext,
  ): Promise<PluginMachineProviderResourceResult>;
  /** Idempotent: reuse existing running compute instead of allocating a duplicate. */
  resume?(
    context: PluginMachineProviderResourceLifecycleContext,
  ): Promise<PluginMachineProviderResourceResult>;
  remove(
    context: PluginMachineProviderRemoveContext,
  ): Promise<PluginMachineProviderRemoveResult>;
}
