import { rejectMultipleWorkspaceSelectors } from "./shared.js";
import { z } from "zod";
import { operationResponseSchema } from "./operation.js";
import {
  aiServiceSelectionSchema,
  aiServiceSelectionsSchema,
  aiServiceStatusSchema,
  aiTaskSchema,
  aiTextTaskSchema,
  appSettingsSchema,
  appDefaultKeybindingsSchema,
  appKeybindingOverridesSchema,
  appKeybindingsSchema,
  appThemeSchema,
  availableModelSchema,
  experimentsSchema,
  featureFlagsSchema,
  jsonValueSchema,
  permissionModeSchema,
  pluginThemeMetaSchema,
  providerInfoSchema,
  serverRouteKindSchema,
} from "@bb/domain";
import { providerHealthSchema as providerHealthSchema } from "@bb/provider-bridge-protocol/provider-maintenance";
import { hostPlatformSchema } from "@bb/host-daemon-contract/local";
import { machineEnvironmentSetSchema } from "./machine-environment.js";
import { systemVoiceTranscriptionResponseSchema } from "./system-voice.js";
import {
  systemEnvironmentProviderSchema,
  systemEnvironmentProvidersResponseSchema,
} from "./system-environment-providers.js";
export {
  systemEnvironmentProviderSchema,
  systemEnvironmentProvidersResponseSchema,
} from "./system-environment-providers.js";
export { systemVoiceTranscriptionResponseSchema } from "./system-voice.js";
const machineEnvironmentReplacementVariableSchema =
  machineEnvironmentSetSchema.extend({
    value: machineEnvironmentSetSchema.shape.value.nullable(),
  });

export const machineEnvironmentReplaceSchema = z
  .object({
    variables: z.array(machineEnvironmentReplacementVariableSchema),
  })
  .strict()
  .superRefine(({ variables }, context) => {
    const names = new Set<string>();
    for (const [index, variable] of variables.entries()) {
      if (names.has(variable.name)) {
        context.addIssue({
          code: "custom",
          path: ["variables", index, "name"],
          message: "Machine environment variable names must be unique",
        });
      }
      names.add(variable.name);
    }
  });
export type MachineEnvironmentReplace = z.infer<
  typeof machineEnvironmentReplaceSchema
>;

export const systemExecutionOptionsModelLoadErrorCodeSchema = z.enum([
  "provider_unavailable",
  "missing_executable",
  "auth_required",
  "timeout",
  "failed",
]);
export type SystemExecutionOptionsModelLoadErrorCode = z.infer<
  typeof systemExecutionOptionsModelLoadErrorCodeSchema
>;

export const systemExecutionOptionsModelLoadErrorSchema = z.object({
  providerId: z.string().min(1),
  code: systemExecutionOptionsModelLoadErrorCodeSchema,
  detail: z.string().min(1).nullable(),
});
export type SystemExecutionOptionsModelLoadError = z.infer<
  typeof systemExecutionOptionsModelLoadErrorSchema
>;

export const systemExecutionOptionsResponseSchema = z.object({
  providers: z.array(providerInfoSchema),
  permissionCeiling: permissionModeSchema,
  models: z.array(availableModelSchema),
  selectedOnlyModels: z.array(availableModelSchema),
  modelLoadError: systemExecutionOptionsModelLoadErrorSchema.nullable(),
});
export type SystemExecutionOptionsResponse = z.infer<
  typeof systemExecutionOptionsResponseSchema
>;

const systemProviderHostQueryFields = {
  hostId: z.string().min(1),
  environmentId: z.string().min(1),
} as const;

export const systemProvidersQuerySchema = z
  .object({
    ...systemProviderHostQueryFields,
    capability: z.enum(["usage"]),
  })
  .partial()
  .superRefine(rejectMultipleWorkspaceSelectors);
export type SystemProvidersQuery = z.infer<typeof systemProvidersQuerySchema>;

export const systemProviderStatesQuerySchema = z
  .object({
    ...systemProviderHostQueryFields,
    capability: z.enum(["usage"]),
    providerId: z.string().min(1),
  })
  .partial()
  .superRefine(rejectMultipleWorkspaceSelectors);
export type SystemProviderStatesQuery = z.infer<
  typeof systemProviderStatesQuerySchema
>;

export const systemExecutionOptionsQuerySchema = z
  .object({
    ...systemProviderHostQueryFields,
    providerId: z.string().min(1),
    projectId: z.string().min(1),
    selectedModel: z.string().min(1),
    preferCached: z.enum(["true", "false"]),
  })
  .partial()
  .superRefine(rejectMultipleWorkspaceSelectors)
  .superRefine((query, context) => {
    if (query.projectId !== undefined && query.environmentId !== undefined) {
      context.addIssue({
        code: "custom",
        message: "projectId and environmentId are mutually exclusive",
      });
    }
  });
export type SystemExecutionOptionsQuery = z.infer<
  typeof systemExecutionOptionsQuerySchema
>;

export const systemUsageLimitsQuerySchema = z.object({
  refresh: z.enum(["true", "false"]).optional(),
  hostId: z.string().min(1).optional(),
  providerId: z.string().min(1).optional(),
});
export type SystemUsageLimitsQuery = z.infer<
  typeof systemUsageLimitsQuerySchema
>;

export interface SystemVoiceTranscriptionForm {
  [key: string]: string | Blob;
}

export { providerInfoSchema as systemProviderInfoSchema } from "@bb/domain";
export type { ProviderInfo as SystemProviderInfo } from "@bb/domain";

export type SystemVoiceTranscriptionResponse = z.infer<
  typeof systemVoiceTranscriptionResponseSchema
>;

export const systemProviderStateSchema = providerHealthSchema.extend({
  providerId: z.string().min(1),
  displayName: z.string().min(1),
  localLoginCommand: z.string().min(1).nullable(),
  internal_DO_NOT_USE_guidedSignIn: z.boolean(),
  internal_DO_NOT_USE_setupGuidePlanLabel: z.string().min(1).nullable(),
});
export type SystemProviderState = z.infer<typeof systemProviderStateSchema>;

export const systemProviderStatesResponseSchema = z.object({
  providers: z.array(systemProviderStateSchema),
});
export type SystemProviderStatesResponse = z.infer<
  typeof systemProviderStatesResponseSchema
>;

export const systemAiServiceSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1),
  pluginId: z.string().min(1),
  tasks: z.array(aiTaskSchema),
  automaticRank: z.number().int().nonnegative().nullable(),
  status: aiServiceStatusSchema,
});
export type SystemAiService = z.infer<typeof systemAiServiceSchema>;

export const systemAiServicesResponseSchema = z.object({
  selections: aiServiceSelectionsSchema,
  services: z.array(systemAiServiceSchema),
});
export type SystemAiServicesResponse = z.infer<
  typeof systemAiServicesResponseSchema
>;

export const setAiServiceSelectionRequestSchema = z
  .object({
    task: aiTaskSchema,
    selection: aiServiceSelectionSchema,
  })
  .strict();
export type SetAiServiceSelectionRequest = z.infer<
  typeof setAiServiceSelectionRequestSchema
>;

export const testAiServiceRequestSchema = z
  .object({ task: aiTextTaskSchema })
  .strict();
export type TestAiServiceRequest = z.infer<typeof testAiServiceRequestSchema>;

export const testAiServiceResponseSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    pluginId: z.string().min(1),
    serviceId: z.string().min(1),
    displayName: z.string().min(1),
    text: z.string(),
    durationMs: z.number().int().nonnegative(),
  }),
  z.object({
    ok: z.literal(false),
    message: z.string().min(1),
    durationMs: z.number().int().nonnegative(),
  }),
]);
export type TestAiServiceResponse = z.infer<typeof testAiServiceResponseSchema>;

const onboardingStepTelemetrySchema = z.enum([
  "agent",
  "projects",
  "plugins",
  "devices",
]);
const onboardingEntryTelemetrySchema = z.enum(["first_run", "replay"]);
const onboardingStepTelemetryPropertiesSchema = z
  .object({
    step: onboardingStepTelemetrySchema,
    entry: onboardingEntryTelemetrySchema,
  })
  .strict();

const onboardingFailureReasonTelemetrySchema = z.enum([
  "no_host",
  "host_unavailable",
  "timed_out",
  "not_found",
  "permission",
  "command_failed",
  "unsupported",
  "other",
]);

const onboardingFailureDetailTelemetrySchema = z.enum([
  "not_found",
  "permission",
  "network",
  "disk_full",
  "npm_error",
  "verification_failed",
  "unavailable",
  "in_progress",
  "signal",
  "exit_nonzero",
  "denied",
  "expired",
  "login_failed",
  "rate_limited",
  "service_unavailable",
  "account_unavailable",
  "invalid_code",
  "expired_code",
  "already_used",
  "unauthorized",
  "profile_unavailable",
  "superseded",
  "other",
]);
export type OnboardingFailureDetail = z.infer<
  typeof onboardingFailureDetailTelemetrySchema
>;

const telemetryResourceIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,127}$/);

const agentStatusesTelemetrySchema = z
  .record(z.string().min(1).max(256), providerHealthSchema.shape.status)
  .refine((statuses) => Object.keys(statuses).length <= 64);

const releaseVersionTelemetrySchema = z
  .string()
  .max(32)
  .regex(/^\d+(\.\d+){1,3}$/);

export const recordTelemetryEventRequestSchema = z.discriminatedUnion("name", [
  z
    .object({
      name: z.literal("recommendation"),
      properties: z
        .object({
          resource_type: z.enum(["plugin"]),
          resource_id: telemetryResourceIdSchema,
          recommendation_id: z.string().regex(/^[A-Za-z0-9_-]{21}$/),
          action: z.enum(["shown", "selected", "deselected"]),
          surface: z.enum(["onboarding"]),
          entry: onboardingEntryTelemetrySchema,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      name: z.literal("onboarding_operation"),
      properties: z
        .object({
          entry: onboardingEntryTelemetrySchema,
          step: onboardingStepTelemetrySchema,
          operation: z.enum([
            "install",
            "update",
            "scan",
            "import",
            "remote_access",
            "add_machine",
            "enable",
            "disable",
            "load",
            "finish",
          ]),
          outcome: z.enum(["started", "succeeded", "failed"]),
          resource_id: telemetryResourceIdSchema.optional(),
          item_count: z.number().int().nonnegative().optional(),
          succeeded_count: z.number().int().nonnegative().optional(),
          timed_out: z.boolean().optional(),
          unreadable_count: z.number().int().nonnegative().optional(),
          duration_ms: z.number().int().nonnegative().optional(),
          failure_reason: onboardingFailureReasonTelemetrySchema.optional(),
          failure_stage: z.enum(["sign_in", "pairing", "turn_on"]).optional(),
          failure_detail: onboardingFailureDetailTelemetrySchema.optional(),
          exit_code: z.number().int().optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      name: z.literal("onboarding_agent_state"),
      properties: z
        .object({
          entry: onboardingEntryTelemetrySchema,
          agent_installed: z.boolean().nullable(),
          agent_ready: z.boolean().nullable(),
          agent_statuses: agentStatusesTelemetrySchema.optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      name: z.literal("onboarding_sign_in"),
      properties: z
        .object({
          entry: onboardingEntryTelemetrySchema,
          outcome: z.enum([
            "started",
            "ready",
            "exited",
            "failed",
            "cancelled",
          ]),
          resource_id: telemetryResourceIdSchema,
          failure_reason: onboardingFailureReasonTelemetrySchema.optional(),
          failure_detail: onboardingFailureDetailTelemetrySchema.optional(),
          exit_code: z.number().int().optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      name: z.literal("new_thread_blocker"),
      properties: z
        .object({
          reason: z.enum([
            "agent_missing",
            "agent_update",
            "sign_in",
            "model_unavailable",
            "provider_selection",
            "model_selection",
            "project_setup",
          ]),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      name: z.literal("new_thread_submit"),
      properties: z
        .object({
          outcome: z.literal("failed"),
          failure_reason: onboardingFailureReasonTelemetrySchema.optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      name: z.literal("onboarding_exposed"),
      properties: z.object({ entry: onboardingEntryTelemetrySchema }).strict(),
    })
    .strict(),
  z
    .object({
      name: z.literal("onboarding_started"),
      properties: z
        .object({ agent_installed: z.boolean(), agent_ready: z.boolean() })
        .strict(),
    })
    .strict(),
  z
    .object({
      name: z.literal("onboarding_step_reached"),
      properties: onboardingStepTelemetryPropertiesSchema,
    })
    .strict(),
  z
    .object({
      name: z.literal("onboarding_step_completed"),
      properties: onboardingStepTelemetryPropertiesSchema,
    })
    .strict(),
  z
    .object({
      name: z.literal("onboarding_step_skipped"),
      properties: onboardingStepTelemetryPropertiesSchema,
    })
    .strict(),
  z
    .object({
      name: z.literal("onboarding_finished"),
      properties: z
        .object({
          outcome: z.enum(["completed", "skipped"]),
          entry: onboardingEntryTelemetrySchema,
          last_step: onboardingStepTelemetrySchema,
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      name: z.literal("onboarding_left"),
      properties: onboardingStepTelemetryPropertiesSchema,
    })
    .strict(),
  z
    .object({
      name: z.literal("onboarding_error"),
      properties: z
        .object({
          step: onboardingStepTelemetrySchema,
          entry: onboardingEntryTelemetrySchema,
          kind: z.enum(["render", "uncaught", "unhandled_rejection"]),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      name: z.literal("release_notes_opened"),
      properties: z
        .object({
          release_version: releaseVersionTelemetrySchema,
          view: z.enum(["inline", "web"]),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      name: z.literal("plugin_creation_started"),
      properties: z.object({}).strict(),
    })
    .strict(),
]);
export type RecordTelemetryEventRequest = z.infer<
  typeof recordTelemetryEventRequestSchema
>;

export const systemSetupGuideResponseSchema = z.object({
  variant: z.literal("new"),
});
export type SystemSetupGuideResponse = z.infer<
  typeof systemSetupGuideResponseSchema
>;

export const serverAccessAvailabilitySchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("available"),
    serverUrl: z.string().url().optional(),
  }),
  z.object({
    status: z.literal("setup-required"),
    message: z.string(),
  }),
  z.object({ status: z.literal("unavailable"), message: z.string() }),
]);
export type ServerAccessAvailability = z.infer<
  typeof serverAccessAvailabilitySchema
>;

export const serverRouteSchema = z.object({
  providerId: z.string().min(1),
  kind: serverRouteKindSchema,
  displayName: z.string().min(1),
  url: z.string().url(),
});
export type ServerRoute = z.infer<typeof serverRouteSchema>;

export const serverAccessStatusSchema = z.object({
  providers: z.array(
    z.object({
      id: z.string(),
      displayName: z.string(),
      description: z.string(),
      pluginId: z.string().min(1).nullable(),
      routeKind: serverRouteKindSchema,
      availability: serverAccessAvailabilitySchema,
      urls: z.array(z.string().url()),
    }),
  ),
  effectiveUrl: z.string().nullable(),
  urlSource: z.enum(["setting", "BB_EXTERNAL_URL"]).nullable(),
  localNetwork: z.object({
    bindHost: z.enum(["127.0.0.1", "0.0.0.0"]),
    addresses: z.array(z.string()),
    listenerError: z.string().nullable(),
  }),
});
export type ServerAccessStatus = z.infer<typeof serverAccessStatusSchema>;

export const systemConfigResponseSchema = z.object({
  serverId: z.string().min(1),
  routes: z.array(serverRouteSchema),
  serverAccess: serverAccessStatusSchema,
  generalSettings: appSettingsSchema.extend({
    showUnhandledProviderEvents: z.boolean().optional(),
  }),
  keybindings: appKeybindingsSchema,
  defaultKeybindings: appDefaultKeybindingsSchema,
  keybindingOverrides: appKeybindingOverridesSchema,
  experiments: experimentsSchema,
  requireSignIn: z.boolean(),
  performanceDiagnosticsAvailable: z.boolean(),
  appearance: appThemeSchema,
  customThemes: z.array(z.string()),
  pluginThemes: z.array(pluginThemeMetaSchema),
  featureFlags: featureFlagsSchema,
  hostDaemonPort: z.number().nullable(),
  localHelperPorts: z.array(z.number().int().min(1).max(65_535)),
  serverUrl: z.string().url(),
  primaryHostId: z.string().nullable(),
  primaryHostPlatform: hostPlatformSchema.nullable(),
  voiceTranscriptionEnabled: z.boolean(),
  dataDir: z.string(),
});
export type SystemConfigResponse = z.infer<typeof systemConfigResponseSchema>;

export const systemAttentionResponseSchema = z.object({
  hasAttention: z.boolean(),
});
export type SystemAttentionResponse = z.infer<
  typeof systemAttentionResponseSchema
>;

export const themeCatalogResponseSchema = z.object({
  dir: z.string(),
  custom: z.array(z.string()),
  plugins: z.array(pluginThemeMetaSchema),
  active: appThemeSchema,
});
export type ThemeCatalogResponse = z.infer<typeof themeCatalogResponseSchema>;

export const systemVersionResponseSchema = z.object({
  currentCommit: z
    .string()
    .regex(/^[a-f0-9]{40}$/i)
    .nullable(),
  installKind: z.enum(["desktop", "npm", "source"]).nullable(),
  currentVersion: z.string(),
  latestVersion: z.string().nullable(),
  source: z.literal("npm"),
  updateAvailable: z.boolean(),
  isDevelopment: z.boolean(),
  upgradeCommand: z.string(),
});
export type SystemVersionResponse = z.infer<typeof systemVersionResponseSchema>;

export const systemVersionQuerySchema = z.object({
  force: z.enum(["true", "false"]).optional(),
});
export type SystemVersionQuery = z.infer<typeof systemVersionQuerySchema>;

export const systemCliCommandShadowSchema = z.object({
  path: z.string().min(1),
  source: z.enum(["machine", "npm", "other"]),
});
export type SystemCliCommandShadow = z.infer<
  typeof systemCliCommandShadowSchema
>;

export const systemCliCommandStatusSchema = z.object({
  installedPath: z.string().min(1).nullable(),
  onPath: z.boolean(),
  shadowedBy: systemCliCommandShadowSchema.nullable(),
  supported: z.boolean(),
});
export type SystemCliCommandStatus = z.infer<
  typeof systemCliCommandStatusSchema
>;

export const systemServerServiceStatusSchema = z.object({
  serviceFile: z.string().min(1).nullable(),
  state: z.enum(["running", "stopped"]).nullable(),
  unsupportedReason: z.string().min(1).nullable(),
});
export type SystemServerServiceStatus = z.infer<
  typeof systemServerServiceStatusSchema
>;

export const systemServerServiceInstallResultSchema = z.object({
  handoff: z.enum(["restarting", "restart-required"]),
  status: systemServerServiceStatusSchema,
});
export type SystemServerServiceInstallResult = z.infer<
  typeof systemServerServiceInstallResultSchema
>;

export const systemAppUpdateRevisionSchema = z.object({
  commit: z.string().nullable(),
  version: z.string(),
});
export type SystemAppUpdateRevision = z.infer<
  typeof systemAppUpdateRevisionSchema
>;

export const systemAppUpdateSupportSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("supported"),
    mode: z.enum(["npm", "source"]),
  }),
  z.object({
    kind: z.literal("unsupported"),
    reason: z.enum(["development", "desktop", "unmanaged"]),
  }),
]);
export type SystemAppUpdateSupport = z.infer<
  typeof systemAppUpdateSupportSchema
>;

export const systemAppUpdateAvailableSchema = z.object({
  behindSince: z.iso.datetime().nullable(),
  channel: z.enum(["latest", "nightly", "main"]),
  commit: z.string().nullable(),
  commitCount: z.number().int().nonnegative().nullable(),
  subjects: z.array(z.string()),
  version: z.string(),
});
export type SystemAppUpdateAvailable = z.infer<
  typeof systemAppUpdateAvailableSchema
>;

export const systemAppUpdateBlockedSchema = z.object({
  message: z.string(),
  reason: z.enum([
    "detached-head",
    "not-on-main",
    "uncommitted-changes",
    "diverged",
    "fetch-failed",
  ]),
});

export const systemAppUpdateActivitySchema = z.discriminatedUnion("phase", [
  z.object({ phase: z.literal("idle") }),
  z.object({
    output: z.array(z.string()),
    phase: z.literal("preparing"),
    startedAt: z.string(),
    step: z.string(),
    targetVersion: z.string(),
  }),
  z.object({
    phase: z.literal("restarting"),
    startedAt: z.string(),
    targetCommit: z.string().nullable(),
    targetVersion: z.string(),
  }),
]);
export type SystemAppUpdateActivity = z.infer<
  typeof systemAppUpdateActivitySchema
>;

export const systemAppUpdateResultSchema = z.object({
  acknowledged: z.boolean(),
  finishedAt: z.string(),
  from: systemAppUpdateRevisionSchema,
  id: z.string(),
  logTail: z.array(z.string()),
  message: z.string().nullable(),
  outcome: z.enum(["updated", "failed"]),
  phase: z.enum(["prepare", "install", "startup"]).nullable(),
  to: systemAppUpdateRevisionSchema,
});
export type SystemAppUpdateResult = z.infer<typeof systemAppUpdateResultSchema>;

export const systemAppUpdateStatusSchema = z.object({
  desktopUpdateSupported: z.literal(true).optional(),
  activity: systemAppUpdateActivitySchema,
  autoUpdate: z.boolean(),
  available: systemAppUpdateAvailableSchema.nullable(),
  availableSkipped: z.boolean(),
  blocked: systemAppUpdateBlockedSchema.nullable(),
  current: systemAppUpdateRevisionSchema,
  lastResult: systemAppUpdateResultSchema.nullable(),
  runningThreadCount: z.number().int().nonnegative(),
  scheduled: z
    .object({
      requestedAt: z.string(),
      requiredIdleMs: z.number().int().nonnegative(),
    })
    .nullable(),
  support: systemAppUpdateSupportSchema,
});
export type SystemAppUpdateStatus = z.infer<typeof systemAppUpdateStatusSchema>;

export const systemAppUpdateQuerySchema = z.object({
  force: z.enum(["true", "false"]).optional(),
});
export type SystemAppUpdateQuery = z.infer<typeof systemAppUpdateQuerySchema>;

export const systemAppUpdateApplyRequestSchema = z.object({
  confirmInterruptingThreads: z.boolean(),
});
export type SystemAppUpdateApplyRequest = z.infer<
  typeof systemAppUpdateApplyRequestSchema
>;

export const systemAppUpdateAutoRequestSchema = z.object({
  enabled: z.boolean(),
});
export type SystemAppUpdateAutoRequest = z.infer<
  typeof systemAppUpdateAutoRequestSchema
>;

export const systemAppUpdateAcknowledgeRequestSchema = z.object({
  id: z.string().min(1),
});
export type SystemAppUpdateAcknowledgeRequest = z.infer<
  typeof systemAppUpdateAcknowledgeRequestSchema
>;

export const systemConfigReloadResponseSchema = operationResponseSchema;

export const cliSkillMachineStatusSchema = z.enum([
  "installed",
  "outdated",
  "missing",
  "unknown",
]);
export type CliSkillMachineStatus = z.infer<typeof cliSkillMachineStatusSchema>;

export const systemCliSkillsStatusQuerySchema = z.object({
  hostIds: z.string().optional(),
});
export type SystemCliSkillsStatusQuery = z.infer<
  typeof systemCliSkillsStatusQuerySchema
>;

export const systemCliSkillsStatusResponseSchema = z.object({
  machines: z.array(
    z.object({
      hostId: z.string(),
      hostName: z.string(),
      status: cliSkillMachineStatusSchema,
    }),
  ),
});
export type SystemCliSkillsStatusResponse = z.infer<
  typeof systemCliSkillsStatusResponseSchema
>;

export const systemInstallCliSkillsRequestSchema = z.object({
  hostIds: z.array(z.string().min(1)).min(1).max(64),
});
export type SystemInstallCliSkillsRequest = z.infer<
  typeof systemInstallCliSkillsRequestSchema
>;

export const systemInstallCliSkillsResponseSchema = z.object({
  results: z.array(
    z.discriminatedUnion("ok", [
      z.object({
        ok: z.literal(true),
        hostId: z.string(),
        hostName: z.string(),
        installations: z.array(
          z.object({
            name: z.string(),
            path: z.string(),
          }),
        ),
      }),
      z.object({
        ok: z.literal(false),
        hostId: z.string(),
        hostName: z.string(),
        errorMessage: z.string(),
      }),
    ]),
  ),
});
export type SystemInstallCliSkillsResponse = z.infer<
  typeof systemInstallCliSkillsResponseSchema
>;
export type SystemConfigReloadResponse = z.infer<
  typeof systemConfigReloadResponseSchema
>;

export type SystemEnvironmentProvider = z.infer<
  typeof systemEnvironmentProviderSchema
>;

export type SystemEnvironmentProvidersResponse = z.infer<
  typeof systemEnvironmentProvidersResponseSchema
>;

export const systemEnvironmentProvidersQuerySchema = z
  .object({
    projectId: z.string().min(1).optional(),
    hostId: z.string().min(1).optional(),
  })
  .superRefine((query, context) => {
    if (query.hostId !== undefined && query.projectId === undefined) {
      context.addIssue({
        code: "custom",
        path: ["hostId"],
        message: "hostId requires projectId",
      });
    }
  });
export type SystemEnvironmentProvidersQuery = z.infer<
  typeof systemEnvironmentProvidersQuerySchema
>;

export const systemMachineProviderSchema = z.object({
  id: z.string().min(1),
  displayName: z.string().min(1),
  description: z.string().min(1),
  icon: z.string().min(1),
  logoUrl: z.string().min(1).nullable(),
  pluginId: z.string().min(1),
  inputs: jsonValueSchema.nullable(),
  acceptsEmptyInputs: z.boolean(),
  supportsSuspend: z.boolean(),
});
export type SystemMachineProvider = z.infer<typeof systemMachineProviderSchema>;

export const systemMachineProvidersResponseSchema = z.object({
  providers: z.array(systemMachineProviderSchema),
});
export type SystemMachineProvidersResponse = z.infer<
  typeof systemMachineProvidersResponseSchema
>;

export const androidAppArtifactSchema = z.object({
  version: z.string().min(1),
  versionCode: z.number().int().positive(),
  size: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});
export type AndroidAppArtifact = z.infer<typeof androidAppArtifactSchema>;

export interface SystemMobileAppReleasesResponse {
  android: (AndroidAppArtifact & { updatedAt: string }) | null;
}

export const systemProviderCatalogEntrySchema = z.object({
  id: z.string(),
  displayName: z.string(),
  pluginId: z.string(),
  pluginName: z.string(),
  pluginEnabled: z.boolean(),
  enabled: z.boolean(),
  available: z.boolean(),
  logoUrl: z.string().nullable(),
  info: providerInfoSchema.nullable(),
});
export type SystemProviderCatalogEntry = z.infer<
  typeof systemProviderCatalogEntrySchema
>;
export const systemProviderEnabledRequestSchema = z
  .object({ enabled: z.boolean() })
  .strict();
export type SystemProviderEnabledRequest = z.infer<
  typeof systemProviderEnabledRequestSchema
>;

export const desktopQuitStatusSchema = z.object({
  confirmDesktopQuit: z.boolean(),
  runningAgentCount: z.number().int().nonnegative(),
});
export type DesktopQuitStatus = z.infer<typeof desktopQuitStatusSchema>;
