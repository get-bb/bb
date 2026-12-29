import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type {
  SystemProviderCatalogEntry,
  ThreadResponse,
} from "@bb/server-contract";
import { makeProviderInfo } from "@bb/test-helpers/domain-fixtures";
import {
  systemProviderCatalogQueryKey,
  threadQueryKey,
} from "@/hooks/queries/query-keys";

export function ForkableThread({
  thread,
  supportsFork = true,
  supportsSessionRewind = supportsFork,
}: {
  thread: ThreadResponse;
  supportsFork?: boolean;
  supportsSessionRewind?: boolean;
}) {
  const queryClient = useQueryClient();
  useState(() => {
    const info = makeProviderInfo({
      id: thread.providerId,
      capabilities: { supportsFork, supportsSessionRewind },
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
    queryClient.setQueryData(systemProviderCatalogQueryKey(), [entry]);
    queryClient.setQueryData(threadQueryKey(thread.id), thread);
  });
  return null;
}
