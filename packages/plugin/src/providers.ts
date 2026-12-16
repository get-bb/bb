import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { Json } from "./schema.js";
import type { TurnExecution } from "./queue.js";
import * as v from "valibot";
import { defineService, hook, local, method } from "./contract.js";

const id = v.pipe(v.string(), v.nonEmpty());
const model = v.object({
  id: v.string(),
  model: v.string(),
  reasoningDiscovery: v.picklist(["known", "unknown"]),
  supportedReasoningEfforts: v.array(v.object({ reasoningEffort: v.string() })),
  defaultReasoningEffort: v.string(),
});
export const modelCatalog = v.object({
  models: v.array(model),
  selectedOnlyModels: v.array(model),
  modelLoadError: v.nullable(v.object({ providerId: id, code: id })),
});
export const modelQuery = v.strictObject({
  environmentId: id,
  selectedModel: v.optional(id),
});
export const Providers = defineService("providers", {
  list: method({
    id,
    output: v.array(
      v.object({
        id,
        available: v.boolean(),
        capabilities: v.object({ permissionModes: v.array(id) }),
      }),
    ),
  }),
  models:
    local<
      (
        providerId: string,
        input: v.InferOutput<typeof modelQuery>,
        signal?: AbortSignal,
      ) => Promise<v.InferOutput<typeof modelCatalog>>
    >(),
});

type Permission = TurnExecution["permissionMode"];
type Trigger = "/" | "$";
type ComposerAction =
  | { kind: "skills"; trigger: Trigger }
  | {
      kind: "plan" | "goal";
      command: { trigger: Trigger; name: string; trailingText: string };
    };
type Option = { id: string; label: string; description?: string };
export interface ProviderInfo {
  id: string;
  pluginId: string;
  displayName: string;
  family?: string;
  icon?: { glyph: string };
  logoUrl: string | null;
  maintenance: { health: boolean; usage: boolean; installation: boolean };
  capabilities: {
    supportsThreadArchive: boolean;
    supportsThreadRename: boolean;
    supportsServiceTier: boolean;
    supportsNativeUserQuestion: boolean;
    supportsFork: boolean;
    supportsSessionRewind: boolean;
    permissionModes: Permission[];
    modelCatalogScope: "host" | "workspace";
  };
  composerActions: ComposerAction[];
  completedTurnDisplay: "collapse" | "flat";
  activeTurnDisplay?: "rows" | "rollup";
  available: boolean;
  placement?: "host" | "server";
  strings?: {
    signInHint: string;
    expiredHint: string;
    installUrl: string;
    brandPrefix?: string;
    planModeCopy?: string;
    iconTint?: { light: string; dark: string };
  };
  serviceTiers?: (Option & { icon?: string })[];
  reasoningLevels?: (Option & { icon?: string })[];
  extensionKinds?: Record<string, { item: boolean; state: boolean }>;
}
export interface ProviderListing {
  id: string;
  displayName: string;
  pluginId: string;
  pluginName: string;
  pluginEnabled: boolean;
  enabled: boolean;
  available: boolean;
  logoUrl: string | null;
  info: ProviderInfo | null;
}
export type SessionOption = Option & { category?: string } & (
    | { type: "select"; value: string; values: (Option & { group?: string })[] }
    | { type: "boolean"; value: boolean; fixed?: boolean }
  );
export interface PickerModel {
  id: string;
  model: string;
  displayName: string;
  description: string;
  routeProviderId?: string;
  routeProviderLabel?: string;
  reasoningDiscovery: "unknown" | "known";
  supportedReasoningEfforts: {
    reasoningEffort: string;
    label?: string;
    description: string;
  }[];
  defaultReasoningEffort: string;
  supportedServiceTiers?: {
    id: string;
    label?: string;
    description?: string;
  }[];
  sessionOptions?: SessionOption[];
  isDefault: boolean;
}
export interface PickerOptions {
  providers: ProviderInfo[];
  permissionCeiling: Permission;
  models: PickerModel[];
  selectedOnlyModels: PickerModel[];
  modelLoadError: {
    providerId: string;
    code:
      | "provider_unavailable"
      | "missing_executable"
      | "auth_required"
      | "timeout"
      | "failed";
    detail: string | null;
  } | null;
}
type Source =
  | { hostId?: string; environmentId?: never }
  | { environmentId: string; hostId?: never };
export type ProviderFilter = Source & { capability?: "usage" };
export type PickerInput = (
  | { hostId?: string; projectId?: string; environmentId?: never }
  | { environmentId: string; hostId?: never; projectId?: never }
) & { selectedModel?: string; preferCached?: boolean };
export const ProviderDirectory = defineService("providers/directory", {
  list: local<
    (input?: ProviderFilter, signal?: AbortSignal) => Promise<ProviderInfo[]>
  >(),
  catalog: local<() => Promise<ProviderListing[]>>(),
});
export const ProviderPicker = defineService("providers/picker", {
  models:
    local<
      (
        providerId?: string,
        input?: PickerInput,
        signal?: AbortSignal,
      ) => Promise<PickerOptions>
    >(),
});

export interface Readiness {
  providerId: string;
  displayName: string;
  status:
    | "ready"
    | "not_installed"
    | "unauthenticated"
    | "expired"
    | "unsupported_version"
    | "unknown";
  statusMessage: string | null;
  installedVersion: string | null;
  minimumSupportedVersion: string | null;
  canInstall: boolean;
  canUpdate: boolean;
}
export type QuotaWindow = {
  label: string;
  usedPercent: number;
  resetsAt: string | null;
  cost?: { usedUsdCents: number; limitUsdCents: number };
};
export type Usage =
  | { status: "ok"; windows: QuotaWindow[] }
  | { status: "unauthenticated" | "expired" | "not_installed" | "error" };
export const ProviderReadiness = defineService("providers/readiness", {
  states:
    local<
      (
        providerId?: string,
        input?: Source,
        signal?: AbortSignal,
      ) => Promise<{ providers: Readiness[] }>
    >(),
});
export const ProviderUsage = defineService("providers/usage", {
  limits:
    local<
      (
        providerId?: string,
        input?: { hostId?: string; refresh?: boolean },
        signal?: AbortSignal,
      ) => Promise<Record<string, Usage>>
    >(),
});

const scoped = <I extends v.GenericSchema, O extends v.GenericSchema>(
  input: I,
  output: O,
) =>
  Object.freeze({ ...hook({ input, output }), resource: "required" as const });
const entry = v.strictObject({
  name: v.pipe(v.string(), v.regex(/^[A-Z_][A-Z0-9_]*$/)),
  value: v.union([
    v.string(),
    v.strictObject({ serverPath: v.pipe(v.string(), v.startsWith("/")) }),
  ]),
  reason: v.string(),
  recordValue: v.optional(v.boolean()),
});
const address = { id, hostId: id };
export const ProviderEnvironment = defineService("providers/environment", {
  entries: scoped(
    v.object({
      ...address,
      threadId: v.nullable(id),
      projectId: v.nullable(id),
    }),
    v.pipe(v.array(entry), v.maxLength(32)),
  ),
});
export const ProviderEnvironmentHealth = defineService(
  "providers/environment-health",
  {
    check: scoped(
      v.object(address),
      v.nullable(v.strictObject({ label: id, statusMessage: id })),
    ),
  },
);

type NativeRoot =
  | string
  | {
      path: string;
      recursive?: boolean;
      ancestors?: boolean;
      namePrefix?: string;
      skipIfManifest?: string;
    };
type NativeRoots = {
  user?: readonly NativeRoot[];
  project?: readonly NativeRoot[];
};
type ProviderOption = Option & { icon?: string };
type Effort =
  | "none"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "ultracode"
  | "max"
  | "ultra";
export interface ProviderOptionsContext {
  threadId: string;
  projectId: string;
  model: string;
  permissionMode: Permission;
  promptMode?: "plan";
  settings: Readonly<Record<string, boolean | string | number | undefined>>;
}
export interface HostProvider {
  id: string;
  displayName: string;
  family?: string;
  icon?: string;
  bridgeOptions?: Readonly<Record<string, Json>>;
  visibility?: "always" | "installed";
  maintenance?: Partial<ProviderInfo["maintenance"]>;
  capabilities: {
    supportsServiceTier: boolean;
    supportsNativeUserQuestion: boolean;
    fork: "none" | "tip" | "checkpoint";
    supportsManualCompaction: boolean;
    supportsThreadArchive: boolean;
    supportsThreadRename: boolean;
    permissionModes: readonly Permission[];
    reasoningLevels: readonly Effort[];
  };
  composerActions: readonly ("plan" | "goal")[];
  completedTurnDisplay?: ProviderInfo["completedTurnDisplay"];
  activeTurnDisplay?: ProviderInfo["activeTurnDisplay"];
  strings?: ProviderInfo["strings"];
  serviceTiers?: readonly ProviderOption[];
  reasoningLevels?: readonly ProviderOption[];
  extensionKinds?: Readonly<
    Record<string, { item?: StandardSchemaV1; state?: StandardSchemaV1 }>
  >;
  models?: {
    scope?: "workspace" | "host";
    fallback?: readonly {
      id: string;
      displayName: string;
      description: string;
      supportedReasoningEfforts: readonly {
        reasoningEffort: string;
        label?: string;
        description: string;
      }[];
      defaultReasoningEffort: string;
      isDefault: boolean;
    }[];
  };
  env?: { passthrough: readonly string[] };
  nativeSkillRoots?: NativeRoots;
  nativeCommandRoots?: NativeRoots;
  resolvesNativeRoots?: boolean;
  deriveProviderOptions?(
    context: ProviderOptionsContext,
  ): Readonly<Record<string, Json>>;
}
export const HostProviders = defineService("providers/host", {
  register: local<(declaration: HostProvider) => { dispose(): void }>(),
});
