import { useMemo } from "react";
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
