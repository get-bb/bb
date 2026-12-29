import "@bb/shared-ui/icon-extended";
import { useMemo } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { PluginSettingsPage } from "@/components/plugin/PluginSettings";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { SettingsSlotEntryMount } from "@/components/settings/SettingsSlotEntryMount";
import { useSettingsNavState } from "@/components/settings/settings-nav";
import { useRevealSettingsSearchTarget } from "@/components/settings/useRevealSettingsSearchTarget";
import { PageShell } from "@/components/ui/page-shell.js";
import { PageHeaderActions } from "@/components/layout/page-header-actions";
import { SettingsInfoNote } from "@bb/shared-ui/settings-info-note";
import { useIsMember } from "@/lib/membership";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { useSettingsSections } from "@/lib/settings-section-memory";
import {
  usePluginFrontendSettled,
  usePluginSlotKind,
} from "@/lib/plugin-slots";
import { SETTINGS_ROUTE_PATH } from "@/lib/route-paths";
import {
  readSettingsSlot,
  type SettingsNavSection,
} from "@/lib/settings-sections";
import { SETTINGS_PLUGIN_ID, SETTINGS_SLOTS } from "@/lib/settings-slots";

function OwnerSetsNote({ section }: { section: SettingsNavSection }) {
  if (!useIsMember() || section.ownedByOwner !== "most") return null;
  return (
    <SettingsInfoNote
      ariaLabel="Set by the owner"
      title="The owner sets most of these"
    >
      <p>
        They count for everyone who uses this bb. You can change what is kept in
        this browser.
      </p>
    </SettingsInfoNote>
  );
}

function SettingsSectionContent({ section }: { section: SettingsNavSection }) {
  const ownHeader = section.layout === "own-header";
  const content = (
    <SettingsSlotEntryMount
      entry={section}
      slot={SETTINGS_SLOTS.section}
      input={{ Actions: PageHeaderActions }}
      className={ownHeader ? undefined : "space-y-8"}
    />
  );
  if (ownHeader) return content;
  return (
    <SettingsPage description={section.description}>
      <OwnerSetsNote section={section} />
      {content}
    </SettingsPage>
  );
}

function SettingsContent() {
  const { pathname } = useLocation();
  const experiments = useSystemConfig().data?.experiments;
  const sections = useSettingsSections();
  const {
    activePluginId,
    activeSection,
    hasUnknownSection,
    sections: listedSections,
  } = useSettingsNavState();
  const section = sections.find((entry) => entry.id === activeSection);
  const isMember = useIsMember();
  const settled = usePluginFrontendSettled(SETTINGS_PLUGIN_ID);
  const switchedOff =
    section?.experiments?.every((key) => experiments?.[key] === false) ===
      true ||
    (isMember && section?.ownedByOwner === "all");
  if (hasUnknownSection && !settled) return <PageShell>{null}</PageShell>;
  if (hasUnknownSection || switchedOff) {
    return <Navigate to={SETTINGS_ROUTE_PATH} replace />;
  }
  if (activePluginId === null && section === undefined && settled) {
    const [first] = listedSections;
    if (first !== undefined) return <Navigate to={first.to} replace />;
  }
  if (section?.layout === "full-width") {
    return (
      <SettingsSlotEntryMount
        entry={section}
        slot={SETTINGS_SLOTS.section}
        input={{ Actions: PageHeaderActions }}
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
