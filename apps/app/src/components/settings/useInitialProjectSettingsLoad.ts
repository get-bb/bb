import { useEffect, useState } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";

const FIRST_LOAD_TIMEOUT_MS = 9000;

export function useInitialProjectSettingsLoad(key: QueryKey, waiting: boolean) {
  const client = useQueryClient();
  const [revealed, setRevealed] = useState(!waiting);
  if (!waiting && !revealed) setRevealed(true);
  useEffect(() => {
    if (revealed) return;
    const timer = window.setTimeout(() => {
      if (client.getQueryState(key)?.status === "pending") {
        void client.cancelQueries({ queryKey: key, exact: true });
      }
      setRevealed(true);
    }, FIRST_LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [client, key, revealed]);

  return !revealed;
}
