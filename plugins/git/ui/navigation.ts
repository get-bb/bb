import type { AppContext } from "@get-bb/plugin-sdk/next";
import { createContextHook } from "@get-bb/plugin-sdk/next/react";

const useGitContext = createContextHook<{
  contextType: AppContext<["navigate"]>;
}>();
export function useGitNavigation() {
  return useGitContext().navigate;
}
