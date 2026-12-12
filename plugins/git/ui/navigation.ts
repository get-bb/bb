import type { AppContext } from "@get-bb/plugin-sdk/next";
import type { navigate } from "@get-bb/plugin-sdk/next/app";
import { createContextHook } from "@get-bb/plugin-sdk/next/react";

const useGitContext = createContextHook<{
  contextType: AppContext<{}, { navigation: typeof navigate }>;
}>();
export function useGitNavigation() {
  return useGitContext().navigation;
}
