import { useState, type ReactNode } from "react";
import type { ProjectDefaultModel, ProjectExecutionDefaults } from "@bb/domain";
import type { ExperimentalProviderModelPickerValue } from "@get-bb/plugin-sdk";
import { Button } from "@bb/shared-ui/button";
import {
  SettingsDetailRow,
  SettingsRowList,
} from "@bb/shared-ui/settings-section";
import { PluginProviderModelPicker } from "@/components/plugin/PluginProviderModelPicker";
import { AttentionBanner } from "@/components/ui/attention-banner";
import { useUpdateProject } from "@/hooks/mutations/project-mutations";
import { useSystemExecutionOptions } from "@/hooks/queries/system-queries";

interface ProjectDefaultModelSettingProps {
  children: ReactNode;
  defaultModel: ProjectDefaultModel | null;
  projectId: string;
  rememberedDefaults: ProjectExecutionDefaults | null;
}

const NO_PICKER_VALUE: ExperimentalProviderModelPickerValue = {
  providerId: "",
  model: "",
  reasoningLevel: "medium",
};

function sameDefaultModel(
  left: ProjectDefaultModel | null,
  right: ExperimentalProviderModelPickerValue,
): boolean {
  return (
    left !== null &&
    left.providerId === right.providerId &&
    left.model === right.model &&
    left.reasoningLevel === right.reasoningLevel
  );
}

type DefaultModelAvailability = "none" | "checking" | "offered" | "missing";

function useProjectDefaultModelAvailability(
  defaultModel: ProjectDefaultModel | null,
): DefaultModelAvailability {
  const query = useSystemExecutionOptions({
    enabled: defaultModel !== null,
    ...(defaultModel !== null ? { providerId: defaultModel.providerId } : {}),
  });
  if (defaultModel === null) {
    return "none";
  }
  if (query.isError || query.data?.modelLoadError) {
    return "offered";
  }
  if (query.data === undefined || query.isPlaceholderData) {
    return "checking";
  }
  const providerOffered = query.data.providers.some(
    (provider) => provider.id === defaultModel.providerId,
  );
  const modelOffered = [
    ...query.data.models,
    ...query.data.selectedOnlyModels,
  ].some((model) => model.model === defaultModel.model);
  return providerOffered && modelOffered ? "offered" : "missing";
}

export function ProjectDefaultModelSetting({
  children,
  defaultModel,
  projectId,
  rememberedDefaults,
}: ProjectDefaultModelSettingProps) {
  const updateProject = useUpdateProject();
  const [isChoosing, setIsChoosing] = useState(false);
  const [pendingDefaultModel, setPendingDefaultModel] =
    useState<ProjectDefaultModel | null>(null);
  const availability = useProjectDefaultModelAvailability(defaultModel);
  const unavailable = availability === "missing";

  const pickerDefaultModel = pendingDefaultModel ?? defaultModel;
  const save = (next: ProjectDefaultModel | null) => {
    setPendingDefaultModel(next);
    updateProject.mutate(
      { id: projectId, defaultModel: next },
      {
        onSettled: () => {
          setPendingDefaultModel(null);
          setIsChoosing(false);
        },
      },
    );
  };
  const handlePickerChange = (next: ExperimentalProviderModelPickerValue) => {
    if (next.model.length === 0 || sameDefaultModel(pickerDefaultModel, next)) {
      return;
    }
    save({
      providerId: next.providerId,
      model: next.model,
      reasoningLevel: next.reasoningLevel,
    });
  };
  const handleSetDefault = () => {
    if (rememberedDefaults !== null) {
      save({
        providerId: rememberedDefaults.providerId,
        model: rememberedDefaults.model,
        reasoningLevel: rememberedDefaults.reasoningLevel,
      });
      return;
    }
    setIsChoosing(true);
  };

  const showPicker = availability === "offered" || isChoosing;

  return (
    <div className="space-y-3">
      {unavailable && defaultModel !== null ? (
        <AttentionBanner title="Default model is no longer available">
          <p className="text-subtle-foreground">
            {`${defaultModel.providerId} no longer offers ${defaultModel.model}. New threads in this project use the last options you used here until you choose another default.`}
          </p>
        </AttentionBanner>
      ) : null}
      <SettingsRowList>
        <SettingsDetailRow label="Default model">
          {showPicker ? (
            <PluginProviderModelPicker
              value={pickerDefaultModel ?? NO_PICKER_VALUE}
              onChange={handlePickerChange}
              disabled={updateProject.isPending}
            />
          ) : defaultModel !== null ? (
            <span className="font-mono text-xs">{`${defaultModel.providerId} ${defaultModel.model}`}</span>
          ) : (
            <span>
              None. New threads start with the last options used here.
            </span>
          )}
          {defaultModel === null && !isChoosing ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={updateProject.isPending}
              onClick={handleSetDefault}
            >
              Set default
            </Button>
          ) : null}
          {unavailable && !isChoosing ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={updateProject.isPending}
              onClick={() => setIsChoosing(true)}
            >
              Choose another model
            </Button>
          ) : null}
          {defaultModel !== null ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={updateProject.isPending}
              onClick={() => save(null)}
            >
              Clear
            </Button>
          ) : null}
        </SettingsDetailRow>
        {children}
      </SettingsRowList>
    </div>
  );
}
