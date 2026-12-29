import type { ReactNode } from "react";
import { SettingsSection } from "@bb/shared-ui/settings-section";
import { ChoiceDropdownSetting } from "@bb/shared-ui/settings-choice-dropdown";
import { useObserve, useService } from "@get-bb/plugin/app";
import { LocalSettings, type PluginChoice } from "@get-bb/plugin/bb-only";

type ChoiceGroup = PluginChoice["group"];

const NO_CHOICES: readonly PluginChoice[] = [];

export function usePluginChoices(): readonly PluginChoice[] {
  const { pluginChoices } = useService(LocalSettings);
  return useObserve(pluginChoices.observe()).data ?? NO_CHOICES;
}

export function PluginChoiceRows({ group }: { group: ChoiceGroup }) {
  const { pluginChoices } = useService(LocalSettings);
  return usePluginChoices()
    .filter((choice) => choice.group === group)
    .map((choice) => {
      const selected = choice.options.find(
        ({ key }) => key === choice.selected,
      );
      return selected === undefined ? null : (
        <ChoiceDropdownSetting
          key={choice.id}
          label={choice.label}
          description={choice.description}
          triggerAriaLabel={choice.menuLabel}
          options={choice.options}
          selected={selected}
          onSelect={(option) => pluginChoices.choose(choice.id, option)}
        />
      );
    });
}

export function PluginChoiceSection({
  group,
  title,
  description,
}: {
  group: ChoiceGroup;
  title: string;
  description: string;
}): ReactNode {
  const choices = usePluginChoices();
  if (!choices.some((choice) => choice.group === group)) return null;
  return (
    <SettingsSection title={title} description={description}>
      <div className="space-y-5">
        <PluginChoiceRows group={group} />
      </div>
    </SettingsSection>
  );
}
