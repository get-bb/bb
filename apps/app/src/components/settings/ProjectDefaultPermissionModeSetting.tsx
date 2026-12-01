import type { PermissionMode, ProjectExecutionDefaults } from "@bb/domain";
import { OptionPicker, type PickerOption } from "@bb/shared-ui/option-picker";
import { useUpdateProject } from "@/hooks/mutations/project-mutations";
import { PERMISSION_MODE_OPTIONS } from "@/lib/permission-mode-options";
import { ProjectDefaultRow, notSetDescription } from "./ProjectDefaultRow";

const NOT_SET_VALUE = "";

type PermissionModePickerValue = PermissionMode | typeof NOT_SET_VALUE;

const OPTIONS: readonly PickerOption<PermissionModePickerValue>[] = [
  {
    value: NOT_SET_VALUE,
    label: "Not set",
    description: "New threads use the last permission mode used here",
  },
  ...PERMISSION_MODE_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
    description: option.description,
    ...(option.tone === undefined ? {} : { tone: option.tone }),
  })),
];

function permissionModeLabel(mode: PermissionMode): string {
  return (
    PERMISSION_MODE_OPTIONS.find((option) => option.value === mode)?.label ??
    mode
  );
}

export function ProjectDefaultPermissionModeSetting({
  defaultPermissionMode,
  projectId,
  lastUsed,
}: {
  defaultPermissionMode: PermissionMode | null;
  projectId: string;
  lastUsed: ProjectExecutionDefaults | null | undefined;
}) {
  const updateProject = useUpdateProject();
  const pending = updateProject.isPending
    ? (updateProject.variables.defaultPermissionMode ?? null)
    : defaultPermissionMode;

  return (
    <ProjectDefaultRow
      label="Permission mode"
      description={
        pending === null
          ? notSetDescription(
              lastUsed === undefined
                ? null
                : lastUsed === null
                  ? `New threads use ${permissionModeLabel("auto")}.`
                  : `Uses the last one used here: ${permissionModeLabel(lastUsed.permissionMode)}.`,
            )
          : undefined
      }
    >
      <OptionPicker
        label="Default permission mode"
        value={pending ?? NOT_SET_VALUE}
        options={OPTIONS}
        align="end"
        disabled={updateProject.isPending}
        onChange={(value) => {
          const next = value === NOT_SET_VALUE ? null : value;
          if (next === defaultPermissionMode) return;
          updateProject.mutate({ id: projectId, defaultPermissionMode: next });
        }}
      />
    </ProjectDefaultRow>
  );
}
