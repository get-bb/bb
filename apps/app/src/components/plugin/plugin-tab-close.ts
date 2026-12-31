import type { PluginPanelFixedPanelTab } from "@/lib/fixed-panel-tabs-state";
import { parsePersistedPluginPanelParams } from "@/lib/plugin-json-value";
import { isAnyPanelTab, isNavTab, isThreadTab } from "@/lib/plugin-slots";
import {
  pluginPanelSurface,
  type PluginActionTabSlot,
  type PluginTabContext,
} from "./PluginTabs";

function runPluginTabClose(
  slot: PluginActionTabSlot,
  tab: PluginPanelFixedPanelTab,
  context: PluginTabContext,
): void | Promise<void> {
  const params = parsePersistedPluginPanelParams(tab.paramsJson);
  if (isAnyPanelTab(slot)) {
    return slot.onClose?.({ surface: pluginPanelSurface(context), params });
  }
  if (isThreadTab(slot) && context.kind === "thread") {
    return slot.onClose?.({
      threadId: context.threadId,
      environment: context.environment,
      params,
    });
  }
  if (isNavTab(slot) && context.kind === "nav-panel") {
    return slot.onClose?.({ subPath: context.subPath, params });
  }
}

export async function closePluginTab(
  slot: PluginActionTabSlot,
  tab: PluginPanelFixedPanelTab,
  context: PluginTabContext,
): Promise<boolean> {
  try {
    await runPluginTabClose(slot, tab, context);
    return true;
  } catch (error) {
    console.warn(
      `[plugin:${slot.pluginId}] tab "${slot.id}" could not close: ${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
}
