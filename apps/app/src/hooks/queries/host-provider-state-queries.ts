import {
  queryOptions,
  useQueries,
  type QueryClient,
} from "@tanstack/react-query";
import type { SystemProviderState } from "@bb/server-contract";
import { sdk } from "@bb/app-kit/sdk";
import { hostProviderStateQueryKey } from "./query-keys";
import { requireEnabledQueryArg } from "./query-helpers";

function hostProviderStateQueryOptions(args: {
  hostId: string | null;
  providerId: string;
}) {
  const { hostId, providerId } = args;
  return queryOptions({
    queryKey: hostProviderStateQueryKey({ hostId: hostId ?? "", providerId }),
    queryFn: ({ signal }) =>
      sdk.system.providerStates({
        hostId: requireEnabledQueryArg({
          value: hostId,
          hookName: "useHostProviderStatesAsTheyLoad",
          argName: "hostId",
        }),
        providerId,
        signal,
      }),
    staleTime: Infinity,
    retry: false,
  });
}

export type HostProviderCheck =
  | { providerId: string; kind: "pending" }
  | { providerId: string; kind: "unchecked" }
  | {
      providerId: string;
      kind: "answered";
      state: SystemProviderState;
      settledAt: number;
    }
  | { providerId: string; kind: "absent"; settledAt: number }
  | { providerId: string; kind: "failed"; error: unknown; settledAt: number };

export function useHostProviderStatesAsTheyLoad(args: {
  hostId: string | null;
  providerIds: readonly string[];
  enabled: boolean;
}): HostProviderCheck[] {
  const { hostId } = args;
  return useQueries({
    queries: args.providerIds.map((providerId) => ({
      ...hostProviderStateQueryOptions({ hostId, providerId }),
      enabled: args.enabled && hostId !== null,
    })),
    combine: (results) =>
      results.map((result, index): HostProviderCheck => {
        const providerId = args.providerIds[index] ?? "";
        if (result.isFetching) return { providerId, kind: "pending" };
        if (result.isPending) return { providerId, kind: "unchecked" };
        if (result.isError) {
          return {
            providerId,
            kind: "failed",
            error: result.error,
            settledAt: result.errorUpdatedAt,
          };
        }
        const state = result.data.providers[0];
        return state === undefined
          ? { providerId, kind: "absent", settledAt: result.dataUpdatedAt }
          : {
              providerId,
              kind: "answered",
              state,
              settledAt: result.dataUpdatedAt,
            };
      }),
  });
}

export async function recheckHostProviderStates(args: {
  queryClient: QueryClient;
  hostId: string;
  providerIds: readonly string[];
}): Promise<void> {
  await Promise.all(
    args.providerIds.map((providerId) =>
      args.queryClient
        .fetchQuery({
          ...hostProviderStateQueryOptions({ hostId: args.hostId, providerId }),
          staleTime: 0,
        })
        .catch(() => undefined),
    ),
  );
}
