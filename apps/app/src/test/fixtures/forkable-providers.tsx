import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SystemProviderCatalogEntry } from "@bb/server-contract";
import { makeProviderInfo } from "@bb/test-helpers/domain-fixtures";
import { systemProviderCatalogQueryKey } from "@/hooks/queries/query-keys";

export function ForkableProviderCatalog({
  providerId,
}: {
  providerId: string;
}) {
  const queryClient = useQueryClient();
  useState(() => {
    const info = makeProviderInfo({
      id: providerId,
      capabilities: { supportsFork: true },
    });
    const entry: SystemProviderCatalogEntry = {
      id: info.id,
      displayName: info.displayName,
      pluginId: info.pluginId,
      pluginName: info.displayName,
      pluginEnabled: true,
      enabled: true,
      available: true,
      logoUrl: null,
      info,
    };
    return queryClient.setQueryData(systemProviderCatalogQueryKey(), [entry]);
  });
  return null;
}
