import { withPlainNames } from "@get-bb/plugin-sdk/internal/plain-names";
import { PageShell } from "@/components/ui/page-shell.js";
import { EmptyStatePanel } from "@bb/shared-ui/empty-state";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import {
  usePluginFrontendSettled,
  usePluginSlotKind,
} from "@/lib/plugin-slots";

interface PluginPanelViewProps {
  pluginId: string;
  panelPath: string;
  subPath: string;
  search?: string;
}

export function PluginPanelView({
  pluginId,
  panelPath,
  subPath,
  search,
}: PluginPanelViewProps) {
  const navPanels = usePluginSlotKind("navPanels");
  const pluginSettled = usePluginFrontendSettled(pluginId);
  const panel =
    navPanels.find(
      (candidate) =>
        candidate.pluginId === pluginId && candidate.path === panelPath,
    ) ?? null;

  if (panel === null) {
    if (!pluginSettled) {
      return (
        <PageShell contentClassName="pt-[calc(var(--bb-app-chrome-row-height)+1rem)] md:pt-[calc(var(--bb-app-chrome-row-height)+1.25rem)]">
          {null}
        </PageShell>
      );
    }
    return (
      <PageShell contentClassName="pt-[calc(var(--bb-app-chrome-row-height)+1rem)] md:pt-[calc(var(--bb-app-chrome-row-height)+1.25rem)]">
        <EmptyStatePanel className="rounded-lg p-6 text-sm">
          This plugin panel is not available. The plugin may have been disabled
          or removed.
        </EmptyStatePanel>
      </PageShell>
    );
  }

  return (
    <div
      className="-m-4 flex min-h-0 flex-1 flex-col overflow-hidden md:-m-5"
      data-testid="plugin-panel-body"
    >
      <PluginSlotMount
        key={`${panel.pluginId}/${panel.id}/${panel.generation}`}
        pluginId={panel.pluginId}
        slotKind="navPanel"
        slotId={panel.id}
      >
        <panel.component
          {...withPlainNames({ subPath, experimental_search: search })}
        />
      </PluginSlotMount>
    </div>
  );
}
