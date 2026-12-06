import {
  APP_SHELL_PLUGIN_LIST_ELEMENT_ID,
  pluginShellSummaryResponseSchema,
} from "@bb/server-contract";
import type { QueryClient } from "@tanstack/react-query";
import { applyAppShellPluginShellSummary } from "@/hooks/cache-owners/plugin-cache-owner";

function parseShellPluginSummary(text: string) {
  try {
    const parsed = pluginShellSummaryResponseSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data.plugins : null;
  } catch {
    return null;
  }
}

export function seedPluginShellSummaryFromAppShell(
  queryClient: QueryClient,
  doc: Document,
  servedAt: number,
): void {
  const element = doc.getElementById(APP_SHELL_PLUGIN_LIST_ELEMENT_ID);
  if (element === null) return;
  element.remove();
  const plugins = parseShellPluginSummary(element.textContent ?? "");
  if (plugins === null) {
    console.warn("bb: ignoring an unreadable plugin summary in the app shell");
    return;
  }
  applyAppShellPluginShellSummary({ queryClient, plugins, servedAt });
}
