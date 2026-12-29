import { useState } from "react";
import { QueryClient, useQueryClient } from "@tanstack/react-query";
import { THREAD_PAGE_PLUGIN_ID } from "@bb/domain";
import { PluginActionContextProvider } from "@/lib/plugin-action-context-provider";
import { ThreadActionCollectors } from "@/lib/thread-actions/thread-action-registry";
import { isPluginAppDefinition } from "@/lib/plugin-app-definition";
import { installPluginRuntime } from "@/lib/plugin-frontend";
import { setPluginSlotRegistrations } from "@/lib/plugin-slots";
import { collectFixturePlugin } from "./plugin-context";
import { makePluginRegistrationSet } from "./plugins";

installPluginRuntime();
const { default: definition } =
  await import("../../../../../plugins/thread-page/app");

export function registerThreadPagePlugin(
  queryClient: QueryClient = new QueryClient(),
): void {
  if (!isPluginAppDefinition(definition)) {
    throw new Error("thread-page's app.tsx exports no plugin app definition");
  }
  setPluginSlotRegistrations(
    THREAD_PAGE_PLUGIN_ID,
    makePluginRegistrationSet(
      collectFixturePlugin(
        THREAD_PAGE_PLUGIN_ID,
        definition,
        undefined,
        undefined,
        undefined,
        queryClient,
      ),
    ),
  );
}

export function ThreadPageActionCollectors({
  requestRename,
}: {
  requestRename: (threadId: string) => void;
}) {
  const queryClient = useQueryClient();
  useState(() => registerThreadPagePlugin(queryClient));
  return (
    <PluginActionContextProvider>
      <ThreadActionCollectors requestRename={requestRename} />
    </PluginActionContextProvider>
  );
}
