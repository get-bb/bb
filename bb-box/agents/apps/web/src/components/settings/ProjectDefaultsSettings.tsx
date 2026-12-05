import { useAtomValue } from "@effect/atom-react";

import {
  defaultThinkingOf,
  resolveModel,
  thinkingLevelsOf,
  thinkingOf,
  type ModelChoice,
} from "../../models";
import { modelCatalogAtom } from "../../state/appSettings";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { ThinkingPicker } from "../chat/ThinkingPicker";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import {
  useScopedSettings,
  useUpdateScopedSettings,
} from "./useScopedSettings";

/** The composer's pickers, sized to sit in a settings row. */
// The row's pickers in the shell of its selects (Astryx's small Selector): the same height,
// hairline and weight, so one column of a settings page holds one kind of control.
const PICKER_TRIGGER_CLASSNAME =
  "max-w-none shrink-0 h-7 border border-(--color-border-emphasized) bg-(--color-background-surface) w-46 min-w-0 justify-between ps-2.5 pe-2 font-normal text-foreground sm:h-7 sm:text-(length:--text-body-size)";

export function ProjectDefaultsSettings() {
  const { environment } = useSettingsScope();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const modelCatalog = useAtomValue(modelCatalogAtom);
  // The models offered here: the deployment's, once they and the server are known.
  const catalog = environment ? modelCatalog : null;
  const stored = settings.newThreadModel;
  // The stored model as the catalog offers it: a model it no longer has, or none stored, gives way
  // to the default model. With no models offered, the stored one is shown as it is.
  const model =
    catalog === null
      ? null
      : (resolveModel(catalog, stored?.model) ?? stored?.model ?? null);
  const unavailable = environment === null;

  const setModel = (value: ModelChoice | null) => {
    updateSettings({ newThreadModel: value });
  };

  const modelRow = (
    <SettingsRow
      serverScoped
      settingKeys={["newThreadModel"]}
      id="default-model"
      title="Model"
      description={"Default model for new threads."}
      status={
        unavailable
          ? undefined
          : settings.newThreadModel === null
            ? "Automatic"
            : undefined
      }
      resetAction={
        settings.newThreadModel !== null ? (
          <SettingResetButton
            label="default model"
            onClick={() => setModel(null)}
          />
        ) : null
      }
      control={
        catalog !== null && model !== null ? (
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
            <ProviderModelPicker
              catalog={catalog}
              model={model}
              triggerClassName={PICKER_TRIGGER_CLASSNAME}
              onModelChange={(next) => setModel({ model: next })}
            />
            <ThinkingPicker
              levels={thinkingLevelsOf(catalog, model)}
              thinking={thinkingOf(catalog, model, stored?.thinking)}
              defaultThinking={defaultThinkingOf(catalog, model)}
              triggerClassName={PICKER_TRIGGER_CLASSNAME}
              onChange={(thinking) => setModel({ model, thinking })}
            />
          </div>
        ) : (
          <span className="text-(length:--text-body-size) text-muted-foreground">
            No providers available
          </span>
        )
      }
    />
  );

  return (
    <SettingsSection id="project-defaults" title="New threads">
      {modelRow}
    </SettingsSection>
  );
}
