import {
  useCallback,
  type ComponentType,
  type Dispatch,
  type SetStateAction,
} from "react";
import type {
  SettingsNavSection,
  SettingsSectionId,
} from "@/lib/settings-sections";
import type { HiddenSettings } from "./settings-search";
import type { SettingsVisibilityProps } from "./settings-section-search";
import { SETTINGS_SECTION_SEARCHES } from "./settings-section-searches";

type SetHiddenSettings = Dispatch<SetStateAction<HiddenSettings>>;

function SectionCollector({
  id,
  onChange,
  visibility: Visibility,
}: {
  id: SettingsSectionId;
  onChange: SetHiddenSettings;
  visibility: ComponentType<SettingsVisibilityProps>;
}) {
  const onHiddenChange = useCallback(
    (titles: readonly string[]) =>
      onChange((current) => ({ ...current, [id]: titles })),
    [id, onChange],
  );
  return <Visibility onHiddenChange={onHiddenChange} />;
}

export function HiddenSettingsCollector({
  onChange,
  sections,
}: {
  onChange: SetHiddenSettings;
  sections: readonly SettingsNavSection[];
}) {
  return sections.map(({ id }) => {
    const { visibility } = SETTINGS_SECTION_SEARCHES[id];
    return visibility ? (
      <SectionCollector
        key={id}
        id={id}
        onChange={onChange}
        visibility={visibility}
      />
    ) : null;
  });
}
