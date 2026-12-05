import { outputJson } from "../../command-result.js";
import { Command } from "commander";
import {
  jsonValueSchema,
  PERSONAL_PROJECT_ID,
  threadVisibilitySchema,
  type EnvironmentMachineSelection,
  type Thread,
  type ThreadParentNotifications,
  type JsonValue,
  type GitBranchSelection,
} from "@bb/domain";
import type {
  CreateThreadEnvironmentArgs,
  ThreadWhereHint,
} from "@bb/server-contract";
import { action, CliUsageError } from "../../action.js";
import { createCliBbSdk } from "../../client.js";
import { missingProjectHint } from "../../context-hints.js";
import { requireTextInput, TEXT_FILE_HELP_SUFFIX } from "../../text-input.js";
import {
  resolveExplicitIdFlag,
  resolveContextThreadId,
} from "../../context-env.js";
import { resolveLocalHostId } from "../../daemon.js";
import {
  resolveMachineHostId,
  resolveMachineTargetOption,
} from "../machine.js";
import {
  collectOption,
  parseReasoningLevel,
  prependErrorContext,
} from "../helpers.js";
import {
  parsePermissionMode,
  buildPromptInputs,
  uploadClientAttachmentInputs,
  PARENT_NOTIFICATIONS_HELP,
  PERMISSION_MODE_HELP,
  PLAN_HELP,
  parseParentNotifications,
  parseServiceTier,
  SERVICE_TIER_HELP,
} from "./helpers.js";
import { parseSpawnSessionOptions } from "./session-state.js";
import { SEND_AT_HELP, parseSendAt } from "./send-time.js";

const PROVIDER_HELP =
  "Provider ID for the thread. Omit to use the project's remembered provider choice";

interface ThreadSpawnCommandOptions {
  prompt?: string;
  promptFile?: string;
  json?: boolean;
  project?: string;
  environment?: string;
  newEnvironment?: string;
  environmentProvider?: string;
  environmentInputs?: string;
  baseBranch?: string;
  parentThread?: string;
  provider?: string;
  model?: string;
  reasoningLevel?: string;
  title?: string;
  lifecycleOwnerThread?: string;
  serviceTier?: string;
  option?: string[];
  permissionMode?: string;
  plan?: boolean;
  parentSelf?: boolean;
  machine?: string;
  host?: string;
  newMachine?: string;
  machineInputs?: string;
  file?: string[];
  image?: string[];
  section?: string;
  pinned?: boolean;
  originKind?: string;
  sourceThread?: string;
  sourceSeqEnd?: string;
  visibility?: string;
  parentNotifications?: string;
  sendAt?: string;
  whereMachine?: string;
  whereProject?: boolean;
}

export function looksLikePath(value: string): boolean {
  return (
    value.includes("/") ||
    value.includes("\\") ||
    /^[A-Za-z]:/u.test(value) ||
    value.startsWith(".") ||
    value.startsWith("~")
  );
}

export function requireHostId(hostId: string | null): string {
  if (!hostId) {
    throw new Error("Cannot reach local host daemon. Is it running?");
  }
  return hostId;
}

export function resolveSpawnEnvironmentValue(
  flagValue?: string,
): string | undefined {
  const trimmedValue = flagValue?.trim();
  if (!trimmedValue) return undefined;
  if (looksLikePath(trimmedValue)) return trimmedValue;
  return resolveExplicitIdFlag({
    flagName: "--environment flag",
    value: trimmedValue,
  });
}

function resolveSpawnParentThreadId(args: {
  parentSelf?: boolean;
  parentThread?: string;
}): string | undefined {
  const explicitParentThreadId = resolveExplicitIdFlag({
    flagName: "--parent-thread",
    value: args.parentThread,
  });
  if (explicitParentThreadId && args.parentSelf) {
    throw new Error("Cannot combine --parent-thread with --parent-self.");
  }
  if (args.parentSelf) {
    const selfThreadId = resolveContextThreadId();
    if (!selfThreadId) {
      throw new Error("--parent-self requires BB_THREAD_ID to be set.");
    }
    return selfThreadId;
  }
  return explicitParentThreadId;
}

export function buildSpawnEnvironment(args: {
  defaultPersonalWorkspace: boolean;
  environmentValue?: string;
  newEnvironmentKind?: string;
  hostId: string | null;
  baseBranch?: string;
}): CreateThreadEnvironmentArgs {
  const environmentValue = args.environmentValue?.trim();
  const newEnvironmentKind = args.newEnvironmentKind?.trim();
  const trimmedBaseBranch = args.baseBranch?.trim();
  const baseBranch: GitBranchSelection = trimmedBaseBranch
    ? { kind: "named", name: trimmedBaseBranch }
    : { kind: "default" };

  if (environmentValue && newEnvironmentKind) {
    throw new Error("Cannot combine --environment with --new-environment.");
  }
  if (trimmedBaseBranch && newEnvironmentKind !== "worktree") {
    throw new Error("--base-branch requires --new-environment worktree.");
  }
  if (newEnvironmentKind) {
    if (newEnvironmentKind === "personal") {
      return {
        type: "host",
        hostId: requireHostId(args.hostId),
        workspace: { type: "personal" },
      };
    }
    if (newEnvironmentKind === "worktree") {
      return {
        type: "host",
        hostId: requireHostId(args.hostId),
        workspace: { type: "managed-worktree", baseBranch },
      };
    }
    throw new Error(
      `Unknown environment kind '${newEnvironmentKind}'. Supported: personal, worktree.`,
    );
  }
  if (!environmentValue) {
    if (args.hostId !== null) {
      return {
        type: "host",
        hostId: args.hostId,
        workspace: args.defaultPersonalWorkspace
          ? { type: "personal" }
          : { type: "unmanaged", path: null },
      };
    }
    return { type: "project-default" };
  }
  if (looksLikePath(environmentValue)) {
    return {
      type: "host",
      hostId: requireHostId(args.hostId),
      workspace: { type: "unmanaged", path: environmentValue },
    };
  }
  return {
    type: "reuse",
    environmentId: environmentValue,
  };
}

/**
 * The where hint of a thread whose provider runs in the bb server: a machine
 * to suggest (with the project the thread is filed under), or the project
 * alone. The server refuses it for a provider that works in an environment.
 */
async function resolveSpawnWhereHint(args: {
  serverUrl: string;
  whereMachine: string | undefined;
  whereProject: boolean | undefined;
}): Promise<ThreadWhereHint | undefined> {
  const target = args.whereMachine?.trim();
  if (args.whereMachine !== undefined && !target) {
    throw new Error("--where-machine needs a machine ID or name.");
  }
  if (target && args.whereProject) {
    throw new Error(
      "Cannot combine --where-machine with --where-project; --where-machine already suggests the thread's project.",
    );
  }
  if (target) {
    return {
      hostId: await resolveMachineHostId({
        serverUrl: args.serverUrl,
        target,
      }),
    };
  }
  return args.whereProject ? { hostId: null } : undefined;
}

function parseJsonFlag(
  flagValue: string | undefined,
  flagName: "--environment-inputs" | "--machine-inputs",
): JsonValue | null {
  if (flagValue === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(flagValue);
  } catch {
    throw new Error(`${flagName} must be valid JSON.`);
  }
  return jsonValueSchema.parse(parsed);
}

async function buildProviderSpawnEnvironment(args: {
  serverUrl: string;
  environmentProvider: string;
  environmentInputs: string | undefined;
  environmentValue: string | undefined;
  newEnvironmentKind: string | undefined;
  baseBranch: string | undefined;
  machineHostId: string | null;
  machine: EnvironmentMachineSelection | null;
  machineInputs: JsonValue | null;
  machineInputsProvided: boolean;
  projectId: string;
  resolveDefaultHostId: () => Promise<string | null>;
}): Promise<CreateThreadEnvironmentArgs> {
  if (args.environmentValue || args.newEnvironmentKind) {
    throw new Error(
      "Cannot combine --environment-provider with --environment or --new-environment.",
    );
  }
  if (args.baseBranch?.trim()) {
    throw new Error(
      "--base-branch requires --new-environment worktree; an --environment-provider takes its branch through --environment-inputs.",
    );
  }
  const requested = args.environmentProvider.trim();
  const providers = await createCliBbSdk(
    args.serverUrl,
  ).environments.listProviders({ projectId: args.projectId });
  const match = providers.find((provider) => provider.id === requested);
  if (match === undefined) {
    const available = providers.map((provider) => provider.id).join(", ");
    throw new Error(
      `Unknown environment provider '${requested}'.${available ? ` Available: ${available}.` : ""}`,
    );
  }
  let inputs = parseJsonFlag(args.environmentInputs, "--environment-inputs");
  if (match.inputs !== null && inputs === null) {
    if (match.acceptsEmptyInputs) {
      inputs = {};
    } else {
      throw new Error(
        `The '${match.id}' environment provider needs --environment-inputs <json>; \`bb environment providers --json\` shows its schema.`,
      );
    }
  }
  if (match.inputs === null && inputs !== null) {
    throw new Error(
      `The '${match.id}' environment provider takes no --environment-inputs.`,
    );
  }
  if (match.machineProviderId) {
    if (args.machine !== null || args.machineHostId !== null)
      throw new Error(
        "This environment provider chooses its own new machine; omit machine selectors.",
      );
    let machineInputs = args.machineInputs;
    if (match.machineInputs !== undefined) {
      if (match.machineInputs !== null && machineInputs === null) {
        if (match.machineAcceptsEmptyInputs) machineInputs = {};
        else {
          throw new Error(
            `The '${match.machineProviderId}' machine provider needs --machine-inputs <json>; \`bb environment providers --json\` shows its schema.`,
          );
        }
      }
      if (match.machineInputs === null && machineInputs !== null) {
        throw new Error(
          `The '${match.machineProviderId}' machine provider takes no --machine-inputs.`,
        );
      }
    }
    return {
      type: "provider",
      environmentProviderId: match.id,
      ...(match.machineInputs === undefined || match.machineInputs === null
        ? {}
        : {
            machine: {
              type: "new" as const,
              machineProviderId: match.machineProviderId,
              inputs: machineInputs,
            },
          }),
      inputs,
    };
  }
  if (args.machineInputsProvided && args.machine === null) {
    throw new Error(
      "--machine-inputs requires --new-machine <provider-id> or a composed --environment-provider.",
    );
  }
  const machine = args.machine ?? {
    type: "existing" as const,
    hostId: requireHostId(
      args.machineHostId ?? (await args.resolveDefaultHostId()),
    ),
  };
  return {
    type: "provider",
    environmentProviderId: match.id,
    machine,
    inputs,
  };
}

export function registerSpawnCommand(
  parent: Command,
  getUrl: () => string,
): void {
  parent
    .command("spawn")
    .aliases(["create", "new"])
    .description(
      "Spawn a new thread; omitted execution flags use remembered project defaults, then the target provider catalog default",
    )
    .option(
      "--prompt <prompt>",
      "Initial prompt for the thread (required unless --prompt-file is given)",
    )
    .option(
      "--prompt-file <path>",
      `Read the initial prompt from a file instead of --prompt; ${TEXT_FILE_HELP_SUFFIX}`,
    )
    .option(
      "--lifecycle-owner-thread <id>",
      "Archive/delete this thread with its lifecycle owner",
    )
    .option("--json", "Print machine-readable JSON output")
    .requiredOption("--project <id>", "Project ID")
    .option(
      "--environment <id-or-path>",
      "Existing environment ID or unmanaged workspace path",
    )
    .option(
      "--new-environment <kind>",
      "Create a fresh environment of the given kind (personal or worktree)",
    )
    .option(
      "--base-branch <branch>",
      "Base branch or ref; a named branch uses origin/<name> unless local has commits it lacks (use refs/heads/<name> to force local)",
    )
    .option(
      "--machine <id-or-name>",
      "Execution machine ID or unambiguous name",
    )
    .option("--host <id-or-name>", "Alias for --machine")
    .option(
      "--new-machine <provider-id>",
      "Create the thread on a new machine from this machine provider",
    )
    .option(
      "--machine-inputs <json>",
      "Persisted non-secret inputs for --new-machine or a composed --environment-provider; store credentials in plugin settings",
    )
    .option("--parent-thread <id>", "Parent thread ID for worker thread links")
    .option("--parent-self", "Parent the new thread to BB_THREAD_ID")
    .option("--provider <id>", PROVIDER_HELP)
    .option(
      "--model <model>",
      "Model ID for the thread. Omit to use the project's remembered default for the resolved provider",
    )
    .option(
      "--reasoning-level <level>",
      "Reasoning level id the model lists: low, medium, high, xhigh, max, or a provider-specific id",
    )
    .option("--title <title>", "Thread title")
    .option("--service-tier <tier>", SERVICE_TIER_HELP)
    .option(
      "--option <option=value>",
      "Choose a value for an option the provider's model lists (see bb provider models); use true or false for an on/off option (repeatable)",
      (value: string, previous: string[] = []) => [...previous, value],
    )
    .option("--permission-mode <mode>", PERMISSION_MODE_HELP)
    .option("--plan", PLAN_HELP)
    .option(
      "--file <path>",
      "Upload an absolute path or file: URL from this CLI machine or pass an uploaded attachment path (repeatable)",
      collectOption,
      [],
    )
    .option(
      "--image <path>",
      "Upload an absolute path or file: URL from this CLI machine or pass an uploaded attachment path (repeatable)",
      collectOption,
      [],
    )
    .option("--section <id>", "Create the thread in a section")
    .option("--pinned", "Create the thread in Pinned")
    .option(
      "--visibility <visibility>",
      "Thread visibility: visible or hidden (a child inherits its parent)",
    )
    .option("--parent-notifications <value>", PARENT_NOTIFICATIONS_HELP)
    .option(
      "--environment-provider <id>",
      "Run on an environment provider by id (list them with `bb environment providers`)",
    )
    .option(
      "--environment-inputs <json>",
      "JSON value for an --environment-provider that declares inputs (`bb environment providers --json` shows the schema)",
    )
    .option("--send-at <when>", SEND_AT_HELP)
    .option(
      "--where-machine <id-or-name>",
      "For a provider that runs in the bb server (such as bb harness): suggest this machine, and the thread's project on it, as where to work. A hint the agent is told once; nothing is provisioned",
    )
    .option(
      "--where-project",
      "For a provider that runs in the bb server: suggest the thread's project as where to work, on no machine in particular",
    )
    .option("--origin-kind <kind>", "Thread origin: fork")
    .option("--source-thread <id>", "Source thread for a fork")
    .option(
      "--source-seq-end <seq>",
      "Fork after the source turn containing this event sequence",
    )
    .action(
      action(async (opts: ThreadSpawnCommandOptions) => {
        const prompt = await requireTextInput({
          file: opts.promptFile,
          fileLabel: "--prompt-file",
          inline: opts.prompt,
          inlineLabel: "--prompt <prompt>",
        });
        const projectId = resolveExplicitIdFlag({
          flagName: "--project flag",
          value: opts.project,
        });
        if (!projectId) {
          throw new CliUsageError({
            code: "missing_required",
            hint: missingProjectHint(),
            message: "Missing required option --project <id>.",
          });
        }
        const environmentValue = resolveSpawnEnvironmentValue(opts.environment);
        if (
          opts.environmentInputs !== undefined &&
          !opts.environmentProvider &&
          !opts.newMachine
        ) {
          throw new Error(
            "--environment-inputs requires --environment-provider <id>.",
          );
        }
        const machineTarget = resolveMachineTargetOption(opts);
        if (machineTarget && opts.newMachine) {
          throw new Error(
            "Cannot combine --new-machine with --machine or --host.",
          );
        }
        if (opts.machineInputs !== undefined && !opts.newMachine) {
          if (!opts.environmentProvider)
            throw new Error(
              "--machine-inputs requires --new-machine <provider-id> or a composed --environment-provider.",
            );
        }
        if (
          machineTarget &&
          environmentValue &&
          !looksLikePath(environmentValue)
        ) {
          throw new Error(
            "Cannot combine --machine or --host with an existing environment ID; that environment already selects its machine.",
          );
        }
        const machineProvider = opts.newMachine
          ? (
              await createCliBbSdk(getUrl()).hosts.experimental_listProviders()
            ).find((provider) => provider.id === opts.newMachine?.trim())
          : undefined;
        if (opts.newMachine && machineProvider === undefined) {
          throw new Error(
            `Unknown machine provider '${opts.newMachine.trim()}'.`,
          );
        }
        let machineInputs = parseJsonFlag(
          opts.machineInputs,
          "--machine-inputs",
        );
        if (
          machineProvider &&
          machineProvider.inputs !== null &&
          machineInputs === null
        ) {
          if (machineProvider.acceptsEmptyInputs) machineInputs = {};
          else {
            throw new Error(
              `The '${machineProvider?.id}' machine provider needs --machine-inputs <json>; \`bb machine providers --json\` shows its schema.`,
            );
          }
        }
        if (
          machineProvider &&
          machineProvider.inputs === null &&
          machineInputs !== null
        ) {
          throw new Error(
            `The '${machineProvider.id}' machine provider takes no --machine-inputs.`,
          );
        }
        const newMachineSelection =
          machineProvider === undefined
            ? null
            : {
                type: "new" as const,
                machineProviderId: machineProvider.id,
                inputs: machineInputs,
              };
        const selectedEnvironmentProvider = opts.environmentProvider;
        if (machineProvider && selectedEnvironmentProvider === undefined) {
          throw new Error(
            `The '${machineProvider.id}' machine provider requires an environment provider; combine --new-machine with --environment-provider <id>.`,
          );
        }
        const needsHostId =
          !opts.environmentProvider &&
          !opts.newMachine &&
          (Boolean(opts.newEnvironment) ||
            (environmentValue !== undefined &&
              looksLikePath(environmentValue)));
        const hostId = machineTarget
          ? await resolveMachineHostId({
              serverUrl: getUrl(),
              target: machineTarget,
            })
          : needsHostId
            ? await resolveLocalHostId()
            : null;
        const environment = selectedEnvironmentProvider
          ? await buildProviderSpawnEnvironment({
              serverUrl: getUrl(),
              environmentProvider: selectedEnvironmentProvider,
              environmentInputs: opts.environmentInputs,
              environmentValue,
              newEnvironmentKind: opts.newEnvironment,
              baseBranch: opts.baseBranch,
              machineHostId: hostId,
              machine: newMachineSelection,
              machineInputs,
              machineInputsProvided: opts.machineInputs !== undefined,
              projectId,
              resolveDefaultHostId: resolveLocalHostId,
            })
          : buildSpawnEnvironment({
              defaultPersonalWorkspace: projectId === PERSONAL_PROJECT_ID,
              environmentValue,
              newEnvironmentKind: opts.newEnvironment,
              hostId,
              baseBranch: opts.baseBranch,
            });
        const reasoningLevel = parseReasoningLevel(opts.reasoningLevel);
        const serviceTier = parseServiceTier(opts.serviceTier);
        const sessionOptions = parseSpawnSessionOptions(opts.option ?? []);
        const permissionMode = parsePermissionMode(opts.permissionMode);
        const visibility =
          opts.visibility === undefined
            ? undefined
            : threadVisibilitySchema.parse(opts.visibility);
        const parentNotifications = parseParentNotifications(
          opts.parentNotifications,
        );
        const parentThreadId = resolveSpawnParentThreadId({
          parentSelf: opts.parentSelf,
          parentThread: opts.parentThread,
        });
        if (opts.originKind !== undefined && opts.originKind !== "fork") {
          throw new Error("--origin-kind must be fork.");
        }
        const sourceSeqEnd =
          opts.sourceSeqEnd === undefined
            ? undefined
            : Number(opts.sourceSeqEnd);
        if (
          sourceSeqEnd !== undefined &&
          (!Number.isInteger(sourceSeqEnd) || sourceSeqEnd < 0)
        ) {
          throw new Error("--source-seq-end must be a non-negative integer.");
        }
        const sendAt =
          opts.sendAt === undefined ? undefined : parseSendAt(opts.sendAt);
        const providerId = opts.provider?.trim();
        const whereHint = await resolveSpawnWhereHint({
          serverUrl: getUrl(),
          whereMachine: opts.whereMachine,
          whereProject: opts.whereProject,
        });

        let thread: Thread;
        try {
          const sdk = createCliBbSdk(getUrl());
          const input = await uploadClientAttachmentInputs({
            input: buildPromptInputs({
              message: prompt,
              plan: opts.plan,
              files: opts.file,
              images: opts.image,
            }),
            resolveProjectId: async () => projectId,
            sdk,
          });
          thread = await sdk.threads.spawn({
            origin: "cli",
            projectId,
            ...(providerId ? { providerId } : {}),
            ...(opts.model ? { model: opts.model } : {}),
            input,
            ...(reasoningLevel ? { reasoningLevel } : {}),
            ...(opts.title ? { title: opts.title } : {}),
            ...(serviceTier ? { serviceTier } : {}),
            ...(Object.keys(sessionOptions).length > 0
              ? { sessionOptions }
              : {}),
            ...(permissionMode ? { permissionMode } : {}),
            ...(visibility ? { visibility } : {}),
            environment,
            ...(whereHint ? { whereHint } : {}),
            startedOnBehalfOf: null,
            originKind: opts.originKind ?? null,
            ...(parentThreadId ? { parentThreadId } : {}),
            ...(process.env.BB_THREAD_ID
              ? { senderThreadId: process.env.BB_THREAD_ID }
              : {}),
            ...(parentNotifications ? { parentNotifications } : {}),
            ...(opts.lifecycleOwnerThread !== undefined
              ? { lifecycleOwnerThreadId: opts.lifecycleOwnerThread }
              : {}),
            ...(opts.section ? { sectionId: opts.section } : {}),
            ...(opts.pinned ? { pinned: true } : {}),
            ...(opts.sourceThread ? { sourceThreadId: opts.sourceThread } : {}),
            ...(sourceSeqEnd !== undefined ? { sourceSeqEnd } : {}),
            ...(sendAt !== undefined ? { sendAt } : {}),
          });
        } catch (err: unknown) {
          throw prependErrorContext("Failed to create thread", err);
        }

        if (outputJson(opts, thread)) return;
        console.log(`Thread spawned: ${thread.id}`);
        if (sendAt !== undefined) {
          console.log(
            `First message scheduled for ${new Date(sendAt).toLocaleString()}; the thread stays pending until then.`,
          );
        }
        // A hidden child reports to its parent too, so the promise follows the
        // parent link alone.
        if (
          thread.parentThreadId &&
          thread.parentThreadId === resolveContextThreadId()
        ) {
          console.log(parentNotificationsPromise(thread.parentNotifications));
        }
        printThread(thread);
      }),
    );
}

function parentNotificationsPromise(
  parentNotifications: ThreadParentNotifications,
): string {
  switch (parentNotifications) {
    case "auto":
      return "You will be notified when this thread is done.";
    case "stuck":
      return "You will be notified only if this thread fails, is interrupted, or is blocked.";
    case "off":
      return "You will not be notified about this thread.";
  }
}

function printThread(thread: Thread): void {
  console.log("");
  console.log(`  ID:       ${thread.id}`);
  console.log(
    `  Project:  ${thread.projectId === PERSONAL_PROJECT_ID ? "-" : thread.projectId}`,
  );
  console.log(`  Status:   ${thread.status}`);
  if (thread.visibility === "hidden") {
    console.log("  Visibility: hidden");
  }
  if (thread.archivedAt !== null) {
    console.log(`  Archived: ${new Date(thread.archivedAt).toLocaleString()}`);
  }
  console.log(`  Created:  ${new Date(thread.createdAt).toLocaleString()}`);
  console.log(`  Updated:  ${new Date(thread.updatedAt).toLocaleString()}`);
  console.log("");
}
