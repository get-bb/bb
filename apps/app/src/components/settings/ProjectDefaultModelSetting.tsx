import { useState, type ReactNode } from "react";
import type { ProjectDefaultModel, ProjectExecutionDefaults } from "@bb/domain";
import type { ExperimentalProviderModelPickerValue } from "@get-bb/plugin-sdk";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { PluginProviderModelPicker } from "@/components/plugin/PluginProviderModelPicker";
import { useUpdateProject } from "@/hooks/mutations/project-mutations";
import { useSystemExecutionOptions } from "@/hooks/queries/system-queries";
import { reasoningLevelLabel } from "@/lib/reasoning-labels";
import {
  ProjectDefaultRow,
  ProjectDefaultWarning,
  notSetDescription,
} from "./ProjectDefaultRow";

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

export function ProjectDefaultModelSetting({
  defaultModel,
  projectId,
  lastUsed,
}: {
  defaultModel: ProjectDefaultModel | null;
  projectId: string;
  lastUsed: ProjectExecutionDefaults | null | undefined;
}) {
  const updateProject = useUpdateProject();
  const [isChoosing, setIsChoosing] = useState(false);
  const [pendingDefaultModel, setPendingDefaultModel] =
    useState<ProjectDefaultModel | null>(null);

  const described = defaultModel ?? lastUsed ?? null;
  const catalog = useSystemExecutionOptions({
    enabled: described !== null,
    ...(described !== null ? { providerId: described.providerId } : {}),
  });
  const catalogData =
    catalog.data !== undefined && !catalog.isPlaceholderData
      ? catalog.data
      : undefined;
  const provider = catalogData?.providers.find(
    (entry) => entry.id === described?.providerId,
  );
  const catalogModel = (model: string) =>
    catalogData === undefined
      ? undefined
      : [...catalogData.models, ...catalogData.selectedOnlyModels].find(
          (entry) => entry.model === model,
        );

  let availability: DefaultModelAvailability = "none";
  if (defaultModel !== null) {
    if (catalog.isError || catalog.data?.modelLoadError) {
      availability = "offered";
    } else if (catalogData === undefined) {
      availability = "checking";
    } else {
      availability =
        provider !== undefined && catalogModel(defaultModel.model) !== undefined
          ? "offered"
          : "missing";
    }
  }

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
    if (!isChoosing && availability !== "offered") {
      return;
    }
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
    if (lastUsed !== null && lastUsed !== undefined) {
      save({
        providerId: lastUsed.providerId,
        model: lastUsed.model,
        reasoningLevel: lastUsed.reasoningLevel,
      });
      return;
    }
    setIsChoosing(true);
  };

  const unavailable = availability === "missing";
  const showPicker = isChoosing || (defaultModel !== null && !unavailable);

  let description: ReactNode = undefined;
  if (unavailable && defaultModel !== null) {
    description = (
      <ProjectDefaultWarning>
        {`${provider?.displayName ?? defaultModel.providerId} no longer offers ${defaultModel.model}, so new threads use the last options used here. Choose another model or clear the default.`}
      </ProjectDefaultWarning>
    );
  } else if (defaultModel === null && !isChoosing) {
    description = notSetDescription(
      lastUsed === undefined
        ? null
        : lastUsed === null
          ? "New threads use the provider's default model."
          : `Uses the last one used here: ${catalogModel(lastUsed.model)?.displayName ?? lastUsed.model}, ${reasoningLevelLabel(lastUsed.reasoningLevel, provider)}.`,
    );
  }

  return (
    <ProjectDefaultRow label="Model" description={description}>
      {showPicker ? (
        <PluginProviderModelPicker
          value={pickerDefaultModel ?? NO_PICKER_VALUE}
          onChange={handlePickerChange}
          disabled={updateProject.isPending}
        />
      ) : null}
      {defaultModel === null && !isChoosing ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="px-1"
          disabled={updateProject.isPending}
          onClick={handleSetDefault}
        >
          Set default
        </Button>
      ) : null}
      {unavailable && !isChoosing ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="px-1"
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
          size="icon"
          className="size-7 text-subtle-foreground"
          aria-label="Clear default model"
          disabled={updateProject.isPending}
          onClick={() => save(null)}
        >
          <Icon name="X" className="size-3.5" />
        </Button>
      ) : null}
    </ProjectDefaultRow>
  );
}
