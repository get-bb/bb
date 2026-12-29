import { z } from "zod";
import { completedTurnDisplaySchema } from "./completed-turn-display.js";
import { isValidGitBranchName } from "./git-checkout.js";

export const MANAGED_BRANCH_PREFIX_MAX_LENGTH = 64;

export const DEFAULT_MANAGED_BRANCH_PREFIX = "bb/";

export const LOCAL_NETWORK_SERVER_ACCESS_PROVIDER_ID = "local-network";
export const MANUAL_SERVER_ACCESS_PROVIDER_ID = "direct";

export const IDLE_PROVIDER_SESSION_TIMEOUT_MINUTES = [
  0, 5, 10, 30, 60,
] as const;

export const idleProviderSessionTimeoutMinutesSchema = z.literal(
  IDLE_PROVIDER_SESSION_TIMEOUT_MINUTES,
);

export const managedBranchPrefixSchema = z
  .string()
  .max(MANAGED_BRANCH_PREFIX_MAX_LENGTH)
  .refine((prefix) => isValidGitBranchName(`${prefix}slug-thr_id`), {
    message: "Prefix must start a valid git branch name",
  });

export const mutedMcpSignInSchema = z
  .object({
    providerId: z.string().min(1),
    server: z.string().min(1),
  })
  .strict();
export type MutedMcpSignIn = z.infer<typeof mutedMcpSignInSchema>;

export const appSettingsSchema = z
  .object({
    showKeyboardHints: z.boolean(),
    steerActiveThreadOnEnter: z.boolean(),
    terminalCopyOnSelect: z.boolean(),
    confirmThreadArchive: z.boolean(),
    confirmDesktopQuit: z.boolean(),
    showDiagnosticEvents: z.boolean(),
    keepHistoryAfterContextClear: z.boolean(),
    summarizeShellCommands: z.boolean(),
    resumeThreadsAfterRestart: z.boolean(),
    providerOrder: z.array(z.string().min(1)),
    defaultProviderId: z.string().min(1).nullable(),
    providerCompletedTurnDisplay: z.record(
      z.string().min(1),
      completedTurnDisplaySchema,
    ),
    streamerMode: z.boolean(),
    allowFastServiceTier: z.boolean(),
    telemetryEnabled: z.boolean(),
    managedBranchPrefix: managedBranchPrefixSchema,
    idleProviderSessionTimeoutMinutes: idleProviderSessionTimeoutMinutesSchema,
    machineServerUrl: z
      .string()
      .url()
      .refine((value) => {
        const url = new URL(value);
        return (
          ["http:", "https:"].includes(url.protocol) &&
          !url.username &&
          !url.password
        );
      })
      .nullable(),
    machineGitCredentialsEnabled: z.boolean(),
    serverAccessOrder: z.array(z.string().min(1)),
    localNetworkEnabled: z.boolean(),
    onboardingCompletedAt: z.string().min(1).nullable(),
    earlyAdopter: z.boolean(),
    mutedMcpSignIns: z.array(mutedMcpSignInSchema),
  })
  .strict();
export type AppSettings = z.infer<typeof appSettingsSchema>;

export const defaultAppSettings: AppSettings = {
  showKeyboardHints: true,
  steerActiveThreadOnEnter: true,
  terminalCopyOnSelect: true,
  confirmThreadArchive: true,
  confirmDesktopQuit: true,
  showDiagnosticEvents: false,
  keepHistoryAfterContextClear: false,
  summarizeShellCommands: true,
  resumeThreadsAfterRestart: false,
  providerOrder: [],
  defaultProviderId: null,
  providerCompletedTurnDisplay: {},
  streamerMode: false,
  allowFastServiceTier: true,
  telemetryEnabled: true,
  managedBranchPrefix: DEFAULT_MANAGED_BRANCH_PREFIX,
  idleProviderSessionTimeoutMinutes: 30,
  machineServerUrl: null,
  serverAccessOrder: [],
  localNetworkEnabled: false,
  machineGitCredentialsEnabled: true,
  onboardingCompletedAt: null,
  earlyAdopter: false,
  mutedMcpSignIns: [],
};

export const disabledProviderIdsSchema = z.array(z.string().min(1));

export const serverAccessOriginsSchema = z.array(
  z
    .object({
      providerId: z.string().min(1),
      pluginId: z.string().min(1).nullable(),
      origin: z.string().min(1),
    })
    .strict(),
);

export type ServerAccessOrigin = z.infer<
  typeof serverAccessOriginsSchema
>[number];

export const appSettingsUpdateSchema = z.union([
  appSettingsSchema.extend({
    idleProviderSessionTimeoutMinutes:
      idleProviderSessionTimeoutMinutesSchema.optional(),
    terminalCopyOnSelect: z.boolean().optional(),
    allowFastServiceTier: z.boolean().optional(),
    telemetryEnabled: z.boolean().optional(),
    confirmThreadArchive: z.boolean().optional(),
    confirmDesktopQuit: z.boolean().optional(),
    keepHistoryAfterContextClear: z.boolean().optional(),
    summarizeShellCommands: z.boolean().optional(),
    resumeThreadsAfterRestart: z.boolean().optional(),
    showUnhandledProviderEvents: z.boolean().optional(),
    onboardingCompletedAt: z.string().min(1).nullable().optional(),
    earlyAdopter: z.boolean().optional(),
    mutedMcpSignIns: z.array(mutedMcpSignInSchema).optional(),
  }),
  appSettingsSchema.omit({ showDiagnosticEvents: true }).extend({
    idleProviderSessionTimeoutMinutes:
      idleProviderSessionTimeoutMinutesSchema.optional(),
    terminalCopyOnSelect: z.boolean().optional(),
    allowFastServiceTier: z.boolean().optional(),
    telemetryEnabled: z.boolean().optional(),
    confirmThreadArchive: z.boolean().optional(),
    confirmDesktopQuit: z.boolean().optional(),
    keepHistoryAfterContextClear: z.boolean().optional(),
    summarizeShellCommands: z.boolean().optional(),
    resumeThreadsAfterRestart: z.boolean().optional(),
    showUnhandledProviderEvents: z.boolean(),
    onboardingCompletedAt: z.string().min(1).nullable().optional(),
    earlyAdopter: z.boolean().optional(),
    mutedMcpSignIns: z.array(mutedMcpSignInSchema).optional(),
  }),
]);
export type AppSettingsUpdate = z.infer<typeof appSettingsUpdateSchema>;
