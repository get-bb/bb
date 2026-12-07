import {
  getEnvironment,
  linkThreadEnvironment,
  listThreadEnvironmentLinks,
  unlinkThreadEnvironment,
} from "@bb/db";
import { environmentHolderPluginId } from "@bb/domain";
import type { ThreadEnvironmentLinksResponse } from "@bb/server-contract";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import { refreshProviderRetirement } from "../environments/environment-engine.js";

type LinkDeps = Pick<AppDeps, "db" | "hub">;

interface LinkingThread {
  id: string;
  environmentId: string | null;
  archivedAt: number | null;
}

function refuse(message: string): never {
  throw new ApiError(409, "invalid_request", message);
}

export function readThreadEnvironmentLinks(
  deps: Pick<AppDeps, "db">,
  threadId: string,
): ThreadEnvironmentLinksResponse {
  return {
    environments: listThreadEnvironmentLinks(deps.db, threadId).map((link) => ({
      environmentId: link.environmentId,
      origin: link.origin,
      linkedAt: link.createdAt,
    })),
  };
}

/**
 * Links a thread to an environment it did not make, so that the thread lists
 * it among its work environments and keeps it from automatic cleanup. The
 * environment may belong to another project, as one the thread makes may.
 * Attaching an environment the thread already links changes nothing.
 */
export function attachThreadEnvironment(
  deps: LinkDeps,
  thread: LinkingThread,
  environmentId: string,
): ThreadEnvironmentLinksResponse {
  if (thread.archivedAt !== null)
    refuse(`Thread ${thread.id} is archived and cannot attach an environment`);
  const environment = getEnvironment(deps.db, environmentId);
  if (environment === null)
    throw new ApiError(404, "environment_not_found", "Environment not found");
  if (environment.status === "destroyed")
    refuse(`Environment ${environment.id} was destroyed`);
  if (environment.teardownStatus !== null)
    refuse(`Environment ${environment.id} is being removed`);
  if (environment.ownerThreadId !== null)
    refuse(
      `Environment ${environment.id} is still being prepared for thread ${environment.ownerThreadId}; attach it once it is ready`,
    );
  const holdingPlugin = environmentHolderPluginId(environment.heldBy);
  if (holdingPlugin !== null)
    refuse(`Environment ${environment.id} is held by ${holdingPlugin}`);
  if (environment.id === thread.environmentId)
    refuse(`Thread ${thread.id} already runs in environment ${environment.id}`);
  const linked = linkThreadEnvironment(deps.db, {
    threadId: thread.id,
    environmentId: environment.id,
    origin: "attached",
  });
  if (linked) {
    refreshProviderRetirement(deps, environment.id, "keepers-changed");
    deps.hub.notifyThread(thread.id, ["environment-changed"]);
  }
  return readThreadEnvironmentLinks(deps, thread.id);
}

/**
 * Removes a thread's link to an environment and nothing else: the environment
 * stays, and is cleaned up by the usual rules once nothing keeps it. Detaching
 * an environment the thread does not link changes nothing.
 */
export function detachThreadEnvironment(
  deps: LinkDeps,
  thread: LinkingThread,
  environmentId: string,
): ThreadEnvironmentLinksResponse {
  const unlinked = unlinkThreadEnvironment(deps.db, {
    threadId: thread.id,
    environmentId,
  });
  if (unlinked) {
    refreshProviderRetirement(deps, environmentId, "keepers-changed");
    deps.hub.notifyThread(thread.id, ["environment-changed"]);
  }
  return readThreadEnvironmentLinks(deps, thread.id);
}
