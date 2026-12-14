import { getRelativeHostPath } from "@bb/domain";
import { listEnvironmentsLinkedToThread } from "@bb/db";
import type { AppDeps } from "../../types.js";
import { requirePrimaryHostId } from "../hosts/primary-host.js";
import {
  requireEnvironment,
  requirePublicThread,
} from "../lib/entity-lookup.js";

interface ResolveThreadFileHostIdArgs {
  threadId: string;
  absolutePath: string;
}

function holdsPath(rootPath: string | null, absolutePath: string): boolean {
  if (rootPath === null) return false;
  return (
    getRelativeHostPath({ rootPath, candidatePath: absolutePath }) !== null
  );
}

export function resolveThreadFileHostId(
  deps: Pick<AppDeps, "config" | "db" | "hub">,
  args: ResolveThreadFileHostIdArgs,
): string {
  const thread = requirePublicThread(deps.db, args.threadId);
  const own = thread.environmentId
    ? requireEnvironment(deps.db, thread.environmentId)
    : null;
  const environments = [
    ...(own === null ? [] : [own]),
    ...listEnvironmentsLinkedToThread(deps.db, thread.id),
  ];
  const holder = environments.find(
    (environment) =>
      holdsPath(environment.path, args.absolutePath) ||
      environment.additionalPaths.some((extra) =>
        holdsPath(extra.path, args.absolutePath),
      ),
  );
  return holder?.hostId ?? own?.hostId ?? requirePrimaryHostId(deps);
}
