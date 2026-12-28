import {
  REQUIRED_PROVIDER_ROUTE_METADATA_KEY,
  requiredProviderRouteSchema,
  type JsonObject,
} from "@bb/domain";
import {
  environmentRequiresProviderRoute,
  inheritRequiredProviderRoutes,
  listRequiredProviderRouteMetadata,
  ProviderRouteInheritanceError,
} from "@bb/db";
import type { HostDaemonContributedEnvEntry } from "@bb/host-daemon-contract";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";

export function readRequiredProviderRoute(args: {
  providerId: string;
  metadata: JsonObject;
  corrupt: boolean;
}) {
  const raw = args.metadata[REQUIRED_PROVIDER_ROUTE_METADATA_KEY];
  if (raw === undefined && !args.corrupt) return null;
  const requirement = requiredProviderRouteSchema.safeParse(raw);
  if (!requirement.success || requirement.data.providerId !== args.providerId)
    throw new ApiError(
      409,
      "provider_route_required",
      "This thread's required provider route is invalid or does not match its provider.",
    );
  return requirement.data;
}

export function assertInheritableProviderRoutes(
  deps: Pick<AppDeps, "db">,
  args: Parameters<typeof inheritRequiredProviderRoutes>[1] & {
    providerId: string;
  },
): void {
  try {
    for (const metadata of inheritRequiredProviderRoutes(
      deps.db,
      args,
    ).values()) {
      readRequiredProviderRoute({
        providerId: args.providerId,
        metadata,
        corrupt: false,
      });
    }
  } catch (error) {
    if (error instanceof ProviderRouteInheritanceError)
      throw new ApiError(409, "provider_route_required", error.message);
    if (error instanceof ApiError)
      throw new ApiError(
        409,
        "provider_route_required",
        `The selected provider account this thread must use does not work with ${args.providerId}. Use that account's provider, or choose an account explicitly.`,
      );
    throw error;
  }
}

export function commitRequiresProviderRoute(
  deps: Pick<AppDeps, "db">,
  args: { environmentId: string; callerThreadId: string | null },
): boolean {
  return (
    environmentRequiresProviderRoute(deps.db, args.environmentId) ||
    (args.callerThreadId !== null &&
      listRequiredProviderRouteMetadata(deps.db, args.callerThreadId).length >
        0)
  );
}

export function assertRequiredProviderRoute(args: {
  providerId: string;
  pluginId: string;
  metadata: JsonObject;
  corrupt: boolean;
  contributedEnv: readonly HostDaemonContributedEnvEntry[];
}): void {
  const requirement = readRequiredProviderRoute(args);
  if (requirement === null) return;
  const { marker, requiredEnv } = requirement;
  const contributed = new Map(
    args.contributedEnv
      .filter(
        (entry) =>
          "plugin" in entry.source && entry.source.plugin === args.pluginId,
      )
      .map((entry) => [entry.name, entry.value]),
  );
  if (
    contributed.get(marker.name) !== marker.value ||
    !requiredEnv.every((name) => contributed.has(name))
  )
    throw new ApiError(
      409,
      "provider_route_required",
      "This thread's selected provider account is unavailable. Its routing plugin must be enabled and ready; no default account was used.",
    );
}
