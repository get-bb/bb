import type { Client, Providers } from "@get-bb/plugin";
import { z } from "zod";
import type { AgentEnvironment, PermissionMode } from "./schemas.js";

export type ProviderReads = Pick<Client<typeof Providers>, "list">;
type ProviderRouting = NonNullable<Parameters<ProviderReads["list"]>[0]>;

export function providerRoutingForEnvironment(
  environment: AgentEnvironment,
): ProviderRouting {
  if (environment.type === "reuse") {
    return { environmentId: environment.environmentId };
  }
  if (environment.type === "host" && environment.hostId !== undefined) {
    return { hostId: environment.hostId };
  }
  return {};
}

export async function resolvePermissionMode(
  directory: ProviderReads,
  providerId: string,
  requested: PermissionMode | undefined,
  routing: ProviderRouting = {},
): Promise<PermissionMode> {
  const providers = await directory.list(routing);
  const provider = providers.find((candidate) => candidate.id === providerId);
  if (provider === undefined || provider.available === false) {
    throw new Error(`Provider ${providerId} is not available.`);
  }
  if (
    requested !== undefined &&
    !provider.capabilities.permissionModes.includes(requested)
  ) {
    throw new Error(
      `Permission mode ${requested} is not supported by provider ${providerId}.`,
    );
  }
  if (requested !== undefined) return requested;
  if (provider.capabilities.permissionModes.includes("auto")) {
    return "auto";
  }
  if (provider.capabilities.permissionModes.includes("full")) {
    return "full";
  }
  throw new Error(
    `Provider ${providerId} has no supported default permission mode.`,
  );
}

type TargetThreadReads = { get(threadId: string): Promise<unknown> };

const targetThreadSchema = z
  .object({
    providerId: z.string().min(1),
    environmentId: z.string().min(1).nullable(),
  })
  .passthrough();

async function readTargetThread(threads: TargetThreadReads, threadId: string) {
  try {
    return targetThreadSchema.safeParse(await threads.get(threadId)).data;
  } catch {
    return undefined;
  }
}

export async function resolveExecutionPermissionMode(
  directory: ProviderReads,
  threads: TargetThreadReads,
  execution: {
    providerId: string;
    permissionMode?: PermissionMode;
    environment: AgentEnvironment;
    targetThreadId?: string;
  },
): Promise<PermissionMode> {
  const thread =
    execution.targetThreadId === undefined
      ? undefined
      : await readTargetThread(threads, execution.targetThreadId);
  if (thread !== undefined) {
    return resolvePermissionMode(
      directory,
      thread.providerId,
      execution.permissionMode,
      thread.environmentId === null
        ? {}
        : { environmentId: thread.environmentId },
    );
  }
  return resolvePermissionMode(
    directory,
    execution.providerId,
    execution.permissionMode,
    providerRoutingForEnvironment(execution.environment),
  );
}
