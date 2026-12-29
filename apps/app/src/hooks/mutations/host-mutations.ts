import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Host, PermissionMode } from "@bb/domain";
import { apiClient } from "@/lib/api-server";
import { request } from "@/lib/api";
import { sdk } from "@/lib/sdk";
import { invalidateHostListQueries } from "../cache-owners/mutation-cache-effects";

interface UpdateHostPermissionCeilingRequest {
  hostId: string;
  maxPermissionMode: PermissionMode;
}

export function useUpdateHostPermissionCeiling() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      showErrorToast: false,
    },
    mutationFn: ({
      hostId,
      maxPermissionMode,
    }: UpdateHostPermissionCeilingRequest) =>
      request<Host>(
        apiClient.hosts[":id"]["permission-ceiling"].$patch({
          param: { id: hostId },
          json: { maxPermissionMode },
        }),
      ),
    onSuccess: () => {
      invalidateHostListQueries({ queryClient });
    },
  });
}

export function useRetryHostUpdate() {
  return useMutation({
    mutationFn: (hostId: string) => sdk.hosts.retryUpdate({ hostId }),
  });
}

function useHostLifecycleMutation<Result>(
  mutationFn: (hostId: string) => Promise<Result>,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: () => {
      invalidateHostListQueries({ queryClient });
    },
  });
}

export function useResumeHost() {
  return useHostLifecycleMutation((hostId) =>
    sdk.hosts.experimental_resume({ hostId }),
  );
}

export function useReconnectHost() {
  return useMutation({
    meta: {
      showErrorToast: false,
    },
    mutationFn: (hostId: string) =>
      sdk.hosts.experimental_reconnect({ hostId }),
  });
}
