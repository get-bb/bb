import { useMemo } from "react";
import {
  DEFAULT_ACTIVE_TURN_DISPLAY,
  type ActiveTurnDisplay,
} from "@bb/domain";
import type { PluginProvidersState } from "@get-bb/plugin-sdk";
import { useProviderDirectory } from "@/hooks/queries/system-queries";

const EMPTY_PROVIDERS: readonly never[] = [];

export function useProviders(): PluginProvidersState {
  const query = useProviderDirectory();
  const providers = query.data;
  return useMemo<PluginProvidersState>(
    () =>
      providers === undefined
        ? {
            status: query.isError ? "error" : "loading",
            providers: EMPTY_PROVIDERS,
          }
        : { status: "ready", providers },
    [providers, query.isError],
  );
}

export function useProviderActiveTurnDisplay(
  providerId: string,
): ActiveTurnDisplay {
  const providers = useProviderDirectory().data;
  return (
    providers?.find((provider) => provider.id === providerId)
      ?.activeTurnDisplay ?? DEFAULT_ACTIVE_TURN_DISPLAY
  );
}
