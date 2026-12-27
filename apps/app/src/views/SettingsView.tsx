import "@bb/shared-ui/icon-extended";
import { useMemo } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { PluginSettingsPage } from "@/components/plugin/PluginSettings";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { SettingsSlotEntryMount } from "@/components/settings/SettingsSlotEntryMount";
import { useSettingsNavState } from "@/components/settings/settings-nav";
import { useRevealSettingsSearchTarget } from "@/components/settings/useRevealSettingsSearchTarget";
import { PageShell } from "@/components/ui/page-shell.js";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { useSettingsSections } from "@/hooks/useSettingsNavSections";
import { usePluginSlotKind } from "@/lib/plugin-slots";
import { SETTINGS_ROUTE_PATH } from "@/lib/route-paths";
import {
  readSettingsSlot,
  type SettingsNavSection,
} from "@/lib/settings-sections";
import { SETTINGS_SLOTS } from "@/lib/settings-slots";

function SettingsSectionContent({ section }: { section: SettingsNavSection }) {
  const content = (
    <SettingsSlotEntryMount
      entry={section}
      slot={SETTINGS_SLOTS.section}
      input={{}}
    />
  );
  if (section.layout === "own-header") return content;
  return (
    <SettingsPage description={section.description}>{content}</SettingsPage>
  );
}

function SettingsContent() {
  const { pathname } = useLocation();
  const experiments = useSystemConfig().data?.experiments;
  const sections = useSettingsSections();
  const { activePluginId, activeSection, hasUnknownSection } =
    useSettingsNavState();
  const section = sections.find((entry) => entry.id === activeSection);
  const switchedOff =
    section?.experiment !== undefined &&
    experiments?.[section.experiment] === false;
  if (hasUnknownSection || switchedOff) {
    return <Navigate to={SETTINGS_ROUTE_PATH} replace />;
  }
  if (section?.layout === "full-width") {
    return (
      <SettingsSlotEntryMount
        entry={section}
        slot={SETTINGS_SLOTS.section}
        input={{}}
      />
    );
  }
  return (
    <PageShell key={pathname} contentClassName="pt-4 md:pt-5">
      <div className="mx-auto w-full max-w-3xl pb-10">
        {activePluginId !== null ? (
          <PluginSettingsPage pluginId={activePluginId} />
        ) : section !== undefined ? (
          <SettingsSectionContent section={section} />
        ) : null}
      </div>
    </PageShell>
  );
}

function SettingsBackground() {
  const slots = usePluginSlotKind("appSlots");
  const entries = useMemo(() => readSettingsSlot(slots, "background"), [slots]);
  return entries.map((entry) => (
    <SettingsSlotEntryMount
      key={`${entry.pluginId}:${entry.id}`}
      entry={entry}
      slot={SETTINGS_SLOTS.background}
      input={{}}
    />
  ));
}

export function SettingsView() {
  useRevealSettingsSearchTarget();
  return (
    <>
      <SettingsBackground />
      <SettingsContent />
    </>
  );
}
