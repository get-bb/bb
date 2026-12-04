import {
  findProjectEnvironmentByHostPath,
  getAppSettings,
  getProjectSourceByHost,
  getThread,
  insertHeldEnvironment,
  listProjectSourcesByProjectIds,
  setEnvironmentColumns,
  type EnvironmentRow,
} from "@bb/db";
import {
  canonicalizeHostPath,
  environmentHolderThreadId,
  isAbsoluteHostPath,
  PERSONAL_PROJECT_ID,
  type EnvironmentHolder,
  type EnvironmentMachineSelection,
  type Host,
  type JsonValue,
  type Thread,
} from "@bb/domain";
import { z } from "zod";
import { ApiError } from "../../errors.js";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { getHost, getNonDestroyedHostByLaunchKey } from "@bb/db";
import type { CommandResultSideEffectsDeps } from "../../internal/command-result-side-effects.js";
import { askMachineLaunch } from "../machines/provider-orchestration.js";
import { getMachineProvider } from "../plugins/plugin-machine-provider-registry.js";
import { ensureProjectSourceOnHost } from "../projects/project-source-setup.js";
import {
  getNonDestroyedHostWithStatus,
  requirePublicProject,
} from "../lib/entity-lookup.js";
import {
  getEnvironmentProvider,
  invokeEnvironmentProvider,
  listEnvironmentCompositions,
  type PluginEnvironmentProviderRecord,
} from "../plugins/plugin-environment-provider-registry.js";
import { requirePrimaryHostId } from "../hosts/primary-host.js";
import { buildSuggestedBranchName } from "../threads/thread-create-helpers.js";
import {
  completeProviderSelection,
  toProviderProjectCheckout,
} from "../threads/thread-environment-placement.js";
import { DEFAULT_ENVIRONMENT_PROVIDER_ID } from "./environment-provider-ids.js";
import { once } from "../lib/once.js";
import { threadTitleSettled } from "../threads/thread-metadata-inference.js";
import { assertEnvironmentPathAvailable } from "./path-admission.js";
import { createGitCheckoutInspector } from "./provider-availability.js";
import {
  advanceEnvironmentProvisioning,
  versionOneThreadlessRefusal,
  type ProviderOperationContext,
} from "./environment-engine.js";

type CreationDeps = CommandResultSideEffectsDeps;

export interface CreateEnvironmentBeforeThreadArgs {
  projectId: string;
  hostId: string | null;
  machine: EnvironmentMachineSelection | null;
  provider: { id: string; inputs: JsonValue | null } | null;
  name: string | null;
  heldBy: EnvironmentHolder;
}

function defaultHostId(deps: CreationDeps, projectId: string): string {
  const sources = listProjectSourcesByProjectIds(deps.db, [projectId]).filter(
    (candidate) => candidate.type === "local_path",
  );
  return (
    (sources.find((candidate) => candidate.isDefault) ?? sources[0])?.hostId ??
    requirePrimaryHostId(deps)
  );
}

function refuse(message: string, status: 400 | 404 | 409 = 409): never {
  throw new ApiError(
    status,
    status === 409 ? "environment_provider_rejected" : "invalid_request",
    message,
  );
}

export interface LocatedEnvironment {
  path: string;
  reuse: boolean;
  environment: EnvironmentRow | null;
}

export async function locateEnvironment(
  deps: Pick<CreationDeps, "db">,
  record: PluginEnvironmentProviderRecord,
  args: {
    projectId: string;
    host: Host;
    projectCheckout: ProviderOperationContext["projectCheckout"];
    inputs: JsonValue | null;
  },
): Promise<LocatedEnvironment | null> {
  const locate = record.provider.locate;
  if (locate === null) return null;
  const invocation = await invokeEnvironmentProvider(
    record,
    "environment locate",
    async () =>
      locate({
        host: args.host,
        projectCheckout: args.projectCheckout,
        inputs: args.inputs,
      }),
  );
  if (!invocation.ok)
    throw new ApiError(502, "environment_provider_failed", invocation.error);
  const parsed = z
    .object({
      path: z
        .string()
        .min(1)
        .refine(isAbsoluteHostPath)
        .refine((path) => !path.includes("\0")),
      reuse: z.boolean(),
    })
    .nullable()
    .safeParse(invocation.value);
  if (!parsed.success)
    throw new ApiError(
      502,
      "environment_provider_failed",
      "The environment provider located an invalid path",
    );
  if (parsed.data === null) return null;
  const path = canonicalizeHostPath(parsed.data.path);
  const environment = findProjectEnvironmentByHostPath(
    deps.db,
    args.projectId,
    args.host.id,
    path,
  );
  return {
    path,
    reuse: parsed.data.reuse,
    environment:
      environment === null || environment.status === "destroyed"
        ? null
        : environment,
  };
}

export async function createEnvironmentBeforeThread(
  deps: CreationDeps,
  args: CreateEnvironmentBeforeThreadArgs,
): Promise<EnvironmentRow> {
  const project = requirePublicProject(deps.db, args.projectId);
  const holderThreadId = environmentHolderThreadId(args.heldBy);
  if (holderThreadId !== null) {
    const holder = getThread(deps.db, holderThreadId);
    if (
      holder === null ||
      holder.archivedAt !== null ||
      holder.deletedAt !== null
    )
      refuse(
        `Thread ${holderThreadId} cannot hold an environment: it does not exist, or it is archived or deleted`,
      );
  }
  const requestedProviderId =
    args.provider?.id ??
    (project.id === PERSONAL_PROJECT_ID
      ? DEFAULT_ENVIRONMENT_PROVIDER_ID.personalWorkspace
      : DEFAULT_ENVIRONMENT_PROVIDER_ID.gitWorktree);
  const composition = listEnvironmentCompositions().find(
    (entry) => entry.composition.id === requestedProviderId,
  )?.composition;
  if (args.machine !== null && args.hostId !== null)
    refuse("Name a machine with hostId or with machine, not both", 400);
  if (
    composition !== undefined &&
    (args.hostId !== null ||
      (args.machine !== null &&
        (args.machine.type !== "new" ||
          args.machine.machineProviderId !== composition.machineProviderId)))
  )
    refuse(
      `The "${requestedProviderId}" environment creates a new machine with provider "${composition.machineProviderId}"; machine must select that provider`,
      400,
    );
  const providerId = composition?.environmentProviderId ?? requestedProviderId;
  const requestedMachine: EnvironmentMachineSelection =
    args.machine ??
    (composition === undefined
      ? {
          type: "existing",
          hostId: args.hostId ?? defaultHostId(deps, project.id),
        }
      : {
          type: "new",
          machineProviderId: composition.machineProviderId,
          inputs: null,
        });
  const record = getEnvironmentProvider(providerId);
  if (record === undefined)
    refuse(`No environment provider "${providerId}" is registered`, 404);
  if (record.provider.apiVersion === 1)
    refuse(versionOneThreadlessRefusal(record));
  const selection = await completeProviderSelection(
    deps,
    record,
    project.id,
    {
      machine: requestedMachine,
      inputs:
        args.provider?.inputs ?? (record.provider.inputs === null ? null : {}),
    },
    createGitCheckoutInspector(deps),
  );
  if (selection.machine.type === "new")
    return createEnvironmentOnNewMachine(deps, {
      heldBy: args.heldBy,
      holderThreadId,
      machine: selection.machine,
      name: args.name,
      project,
      record,
      selection,
    });
  const hostId = selection.machine.hostId;
  const host = getNonDestroyedHostWithStatus(deps, hostId);
  if (host === null) refuse(`Machine ${hostId} no longer exists`, 404);
  const located = await locateEnvironment(deps, record, {
    projectId: project.id,
    host,
    projectCheckout: toProviderProjectCheckout(deps.db, {
      checkout: getProjectSourceByHost(deps.db, project.id, hostId),
      hostId,
      projectId: project.id,
    }),
    inputs: selection.inputs,
  });
  if (located?.environment)
    refuse(
      `${located.path} already belongs to environment ${located.environment.id}`,
    );
  if (located !== null)
    assertEnvironmentPathAvailable(deps, {
      hostId,
      path: located.path,
      threadId: null,
    });
  const row = insertHeldEnvironment(deps.db, {
    claimPath: located?.path ?? null,
    projectId: project.id,
    hostId,
    name: args.name,
    heldBy: args.heldBy,
    environmentProviderId: record.provider.id,
    environmentProviderPluginId: record.pluginId,
    environmentProviderSelection: selection,
    environmentProviderInstanceKey: (id) =>
      record.provider.policy.pathKeys === "per-attempt" ? `${id}-1` : id,
    attempt: 1,
    status: "creating",
    createPending: true,
    statusMessage: `Preparing ${record.provider.displayName}…`,
    providerOwnsPath: false,
  });
  deps.hub.notifyEnvironment(row.id, ["environment-created"]);
  void advanceEnvironmentProvisioning(deps, {
    environmentId: row.id,
    creation: { record },
  }).catch((error) =>
    deps.logger.warn(
      { environmentId: row.id, error },
      "Environment creation will resume on the next sweep",
    ),
  );
  return row;
}

function createEnvironmentOnNewMachine(
  deps: CreationDeps,
  args: {
    heldBy: EnvironmentHolder;
    holderThreadId: string | null;
    machine: Extract<EnvironmentMachineSelection, { type: "new" }>;
    name: string | null;
    project: ReturnType<typeof requirePublicProject>;
    record: PluginEnvironmentProviderRecord;
    selection: CreateEnvironmentSelection;
  },
): EnvironmentRow {
  const { project, record } = args;
  const machineRecord = getMachineProvider(args.machine.machineProviderId);
  if (machineRecord === undefined)
    refuse(
      `No machine provider "${args.machine.machineProviderId}" is registered`,
      404,
    );
  if (
    (record.provider.requires.projectCheckout ||
      record.provider.requires.gitRemote) &&
    project.gitRemoteUrl === null
  )
    refuse(
      `${project.name} has no git remote, so a new machine has nothing to clone it from`,
    );
  const key = `environment-${randomUUID()}`;
  const decision = askMachineLaunch(deps, {
    key,
    lifetime: args.holderThreadId === null ? "standalone" : "thread",
    ...(args.holderThreadId === null
      ? {}
      : { ownerThreadId: args.holderThreadId }),
    record: machineRecord,
    inputs: args.machine.inputs,
  });
  const machine = getNonDestroyedHostByLaunchKey(deps.db, key);
  if (decision.action === "reject" || machine === null)
    throw new ApiError(
      409,
      "machine_provider_rejected",
      decision.action === "reject" ? decision.message : "Machine was removed",
    );
  const row = insertHeldEnvironment(deps.db, {
    claimPath: null,
    projectId: project.id,
    hostId: machine.id,
    name: args.name,
    heldBy: args.heldBy,
    environmentProviderId: record.provider.id,
    environmentProviderPluginId: record.pluginId,
    environmentProviderSelection: args.selection,
    environmentProviderInstanceKey: (id) =>
      record.provider.policy.pathKeys === "per-attempt" ? `${id}-1` : id,
    attempt: 1,
    status: "creating",
    createPending: true,
    statusMessage: `Creating ${machineRecord.provider.displayName}…`,
    providerOwnsPath: false,
  });
  deps.hub.notifyEnvironment(row.id, ["environment-created"]);
  void advanceEnvironmentProvisioning(deps, {
    environmentId: row.id,
    creation: { record },
  }).catch((error) =>
    deps.logger.warn(
      { environmentId: row.id, error },
      "Environment creation will resume on the next sweep",
    ),
  );
  return row;
}

type CreateEnvironmentSelection = Awaited<
  ReturnType<typeof completeProviderSelection>
>;

async function waitForNewMachine(
  deps: CreationDeps,
  row: EnvironmentRow,
  signal: AbortSignal,
): Promise<void> {
  for (;;) {
    signal.throwIfAborted();
    const machine = getHost(deps.db, row.hostId);
    if (
      machine === null ||
      machine.destroyedAt !== null ||
      machine.phase === "destroyed"
    )
      throw new Error("The environment's machine no longer exists");
    if (machine.phase === "removing")
      throw new Error(
        machine.statusMessage ?? "The environment's machine was removed",
      );
    if (machine.phase !== "creating") return;
    const machineRecord =
      machine.machineProviderId === null
        ? undefined
        : getMachineProvider(machine.machineProviderId);
    if (machineRecord === undefined || machine.launchKey === null)
      throw new Error("The environment's machine provider is not registered");
    const decision = askMachineLaunch(deps, {
      key: machine.launchKey,
      lifetime: machine.type === "ephemeral" ? "thread" : "standalone",
      ...(machine.ownerThreadId === null
        ? {}
        : { ownerThreadId: machine.ownerThreadId }),
      record: machineRecord,
      inputs: machine.inputs,
    });
    if (decision.action === "reject") throw new Error(decision.message);
    if (decision.action === "ready") return;
    await delay(1_000, undefined, { signal });
  }
}

export async function resolveHeldEnvironmentOperationContext(
  deps: CreationDeps,
  row: EnvironmentRow,
  record: PluginEnvironmentProviderRecord,
  thread: Pick<Thread, "id"> | null,
  signal: AbortSignal,
): Promise<ProviderOperationContext> {
  const selection = row.environmentProviderSelection;
  if (selection === null)
    throw new Error("The environment has no machine to be created on");
  const project = requirePublicProject(deps.db, row.projectId);
  if (selection.machine.type === "new")
    await waitForNewMachine(deps, row, signal);
  const host = getNonDestroyedHostWithStatus(
    deps,
    selection.machine.type === "new" ? row.hostId : selection.machine.hostId,
  );
  if (host === null)
    throw new Error("The environment's machine no longer exists");
  let checkout = getProjectSourceByHost(deps.db, project.id, host.id);
  if (
    selection.machine.type === "new" &&
    record.provider.requires.projectCheckout &&
    checkout === null
  ) {
    setEnvironmentColumns(deps.db, row.id, {
      statusMessage: "Setting up project on machine",
    });
    deps.hub.notifyEnvironment(row.id, ["metadata-changed"]);
    checkout = await ensureProjectSourceOnHost(deps, {
      projectId: project.id,
      projectName: project.name,
      hostId: host.id,
      remoteUrl: project.gitRemoteUrl,
    });
  }
  const projectCheckout = toProviderProjectCheckout(deps.db, {
    checkout,
    hostId: host.id,
    projectId: project.id,
  });
  if (record.provider.requires.projectCheckout && projectCheckout === null)
    throw new Error(
      `The "${record.provider.id}" environment provider works from this project's checkout on the machine, which is no longer configured`,
    );
  return {
    thread: null,
    project,
    host,
    machine: selection.machine,
    projectCheckout,
    gitRemote: record.provider.requires.gitRemote ? project.gitRemoteUrl : null,
    inputs: selection.inputs,
    branchName: once(async () => {
      if (thread !== null) await threadTitleSettled(deps, thread.id);
      const current =
        thread === null ? null : (getThread(deps.db, thread.id) ?? null);
      return buildSuggestedBranchName({
        branchPrefix: getAppSettings(deps.db).managedBranchPrefix,
        title:
          current === null
            ? row.name
            : (current.title ?? current.titleFallback),
        id: current?.id ?? row.id,
      });
    }),
    previous: null,
  };
}
