import {
  getEnvironment,
  getHost,
  getOwnerUserId,
  getThreadPlace,
  hasOtherAuthor,
} from "@bb/db";
import {
  clampPermissionModeToCeiling,
  permissionModeRank,
  type PermissionMode,
} from "@bb/domain";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";

type PermissionCeilingDeps = Pick<AppDeps, "db">;

interface ClampPermissionModeToHostArgs {
  hostId: string | null;
  permissionMode: PermissionMode;
  providerId?: string;
  /** With a thread, the limit for other people counts when any are in it. */
  threadId?: string;
  /** Who writes now, when their message isn't in the thread yet. */
  senderUserId?: string | null;
}

function lowerPermissionMode(
  a: PermissionMode,
  b: PermissionMode,
): PermissionMode {
  return permissionModeRank(a) <= permissionModeRank(b) ? a : b;
}

class HostPermissionCeilingConflictError extends ApiError {}

export function isHostPermissionCeilingConflictError(
  error: unknown,
): error is HostPermissionCeilingConflictError {
  return error instanceof HostPermissionCeilingConflictError;
}

/** The limit for one thread, which is lower when others than the machine's owner write in it. */
function getThreadPermissionCeiling(
  deps: PermissionCeilingDeps,
  args: Pick<
    ClampPermissionModeToHostArgs,
    "hostId" | "senderUserId" | "threadId"
  >,
): PermissionMode {
  const host = args.hostId === null ? null : getHost(deps.db, args.hostId);
  if (host === null) return "full";
  const forOthers = host.othersMaxPermissionMode;
  if (forOthers === null || args.threadId === undefined)
    return host.maxPermissionMode;
  const ownerId = host.ownerUserId ?? getOwnerUserId(deps.db);
  const { senderUserId, threadId } = args;
  const hasOthers =
    (senderUserId != null && senderUserId !== ownerId) ||
    getThreadPlace(deps.db, threadId)?.createdByUserId !== ownerId ||
    hasOtherAuthor(deps.db, { threadId, userId: ownerId });
  return hasOthers
    ? lowerPermissionMode(host.maxPermissionMode, forOthers)
    : host.maxPermissionMode;
}

/** What someone can choose on a machine before there is a thread. */
export function getPermissionCeilingFor(
  deps: PermissionCeilingDeps,
  hostId: string | null,
  userId: string | undefined,
): PermissionMode {
  const host = hostId === null ? null : getHost(deps.db, hostId);
  if (host === null) return "full";
  return host.othersMaxPermissionMode === null ||
    userId === undefined ||
    userId === (host.ownerUserId ?? getOwnerUserId(deps.db))
    ? host.maxPermissionMode
    : lowerPermissionMode(host.maxPermissionMode, host.othersMaxPermissionMode);
}

export function resolveEnvironmentHostId(
  deps: PermissionCeilingDeps,
  environmentId: string | null,
): string | null {
  if (environmentId === null) return null;
  return getEnvironment(deps.db, environmentId)?.hostId ?? null;
}

export function clampPermissionModeToHost(
  deps: Pick<AppDeps, "db" | "providerRegistry">,
  args: ClampPermissionModeToHostArgs,
): PermissionMode {
  const ceiling = getThreadPermissionCeiling(deps, args);
  const supported = args.providerId
    ? deps.providerRegistry.getSupportedPermissionModes(args.providerId)
    : null;
  const clamped = clampPermissionModeToCeiling({
    ceiling,
    permissionMode: args.permissionMode,
    ...(supported ? { permissionModes: supported } : {}),
  });
  if (clamped === null) {
    throw new HostPermissionCeilingConflictError(
      400,
      "host_permission_ceiling_conflict",
      `This machine limits permission mode to ${ceiling}, and provider ${args.providerId} requires a higher mode.`,
    );
  }
  return clamped;
}
