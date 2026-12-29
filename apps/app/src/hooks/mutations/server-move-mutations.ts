import { useMutation, useQueryClient } from "@tanstack/react-query";
import { sdk } from "@/lib/sdk";
import { applyServerMoveStatus } from "../cache-owners/server-move-cache-owner";

export function useCancelServerMove() {
  const queryClient = useQueryClient();

  return useMutation({
    meta: {
      showErrorToast: false,
    },
    mutationFn: () => sdk.experimental_server.cancelMove(),
    onSuccess: (move) => applyServerMoveStatus({ move, queryClient }),
  });
}
