import { usePluginSettingsSections } from "@/hooks/usePluginSettingsSections";
import type { PluginSettingsSectionSlot } from "@/lib/plugin-slots";
import { useOrderedReveal } from "@/lib/lazy-parts";
import { PluginSlotMount } from "./PluginSlotMount";

const ORDERED_SETTINGS_SECTIONS = {
  key: (section: PluginSettingsSectionSlot) =>
    `${section.pluginId}/${section.id}/${section.generation}`,
  parts: (section: PluginSettingsSectionSlot) => [section.component],
};

export function PluginSettingsSections({ pluginId }: { pluginId: string }) {
  const settingsSections = usePluginSettingsSections();
  const sections = settingsSections.filter(
    (section) =>
      section.pluginId === pluginId && section.experimental_page === undefined,
  );
  if (sections.length === 0) return null;
  return <PluginSettingsSectionList sections={sections} />;
}

/** What plugins put on one of bb's own settings pages. */
export function PluginPageSettingsSections({
  page,
  pluginId,
}: {
  page: NonNullable<PluginSettingsSectionSlot["experimental_page"]>;
  pluginId?: string | null;
}) {
  const settingsSections = usePluginSettingsSections();
  const sections = settingsSections.filter(
    (section) =>
      section.experimental_page === page &&
      (pluginId === undefined || section.pluginId === pluginId),
  );
  if (sections.length === 0) return null;
  return <PluginSettingsSectionList sections={sections} />;
}

function PluginSettingsSectionList({
  sections,
}: {
  sections: readonly PluginSettingsSectionSlot[];
}) {
  const revealed = useOrderedReveal(sections, ORDERED_SETTINGS_SECTIONS);
  return (
    <div className="space-y-6" data-testid="plugin-settings-sections">
      {revealed.map((section) => {
        const key = `${section.pluginId}/${section.id}/${section.generation}`;
        return (
          <div key={key} className="space-y-3">
            {section.title === undefined ? null : (
              <h3 className="text-xs font-medium text-foreground">
                {section.title}
              </h3>
            )}
            {section.description === undefined ? null : (
              <p className="text-xs leading-snug text-subtle-foreground/75">
                {section.description}
              </p>
            )}
            <PluginSlotMount
              pluginId={section.pluginId}
              slotKind="settingsSection"
              slotId={section.id}
            >
              <section.component />
            </PluginSlotMount>
          </div>
        );
      })}
    </div>
  );
}
