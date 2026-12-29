import { useStore } from "jotai";
import { useMemo, useSyncExternalStore } from "react";
import type { PluginChoice } from "@get-bb/plugin-sdk/internal/graph-types";
import { SettingsSection } from "@bb/shared-ui/settings-section";
import { ChoiceDropdownSetting } from "@bb/shared-ui/settings-choice-dropdown";
import { createPluginChoices } from "@/lib/local-settings/plugin-choices";
import {
  FILE_OPENERS_TITLE,
  MARKDOWN_SETTINGS_TITLE,
} from "@/lib/plugin-choice-picks";

export function usePluginChoices() {
  const store = useStore();
  const { rows, choose } = useMemo(() => createPluginChoices(store), [store]);
  const { data } = useSyncExternalStore(rows.subscribe, rows.getSnapshot);
  return { choices: data, choose };
}

function PluginChoiceRows({ group }: { group: PluginChoice["group"] }) {
  const { choices, choose } = usePluginChoices();
  return choices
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
          onSelect={(option) => choose(choice.id, option)}
        />
      );
    });
}

export function PluginSlotChoiceRows() {
  return <PluginChoiceRows group="interface" />;
}

export function FileOpenerChoicesSection() {
  const { choices } = usePluginChoices();
  if (!choices.some(({ group }) => group === "fileOpeners")) return null;
  return (
    <SettingsSection
      title={FILE_OPENERS_TITLE}
      description="Automatically use matching plugins, or choose a viewer for each file type. Right-click a file link for a one-off choice."
    >
      <div className="space-y-5">
        <PluginChoiceRows group="fileOpeners" />
      </div>
    </SettingsSection>
  );
}

export function MarkdownRendererChoicesSection() {
  const { choices } = usePluginChoices();
  if (!choices.some(({ group }) => group === "markdown")) return null;
  return (
    <SettingsSection
      title={MARKDOWN_SETTINGS_TITLE}
      description="Choose how code blocks and directives are rendered in Markdown."
    >
      <div className="space-y-5">
        <PluginChoiceRows group="markdown" />
      </div>
    </SettingsSection>
  );
}
