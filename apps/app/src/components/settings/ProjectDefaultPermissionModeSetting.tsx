import type { PermissionMode } from "@bb/domain";
import { OptionPicker, type PickerOption } from "@bb/shared-ui/option-picker";
import { SettingsWithControl } from "@bb/shared-ui/settings-section";
import { useUpdateProject } from "@/hooks/mutations/project-mutations";
import { PERMISSION_MODE_OPTIONS } from "@/lib/permission-mode-options";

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

export function ProjectDefaultPermissionModeSetting({
  defaultPermissionMode,
  projectId,
}: {
  defaultPermissionMode: PermissionMode | null;
  projectId: string;
}) {
  const updateProject = useUpdateProject();
  const pending = updateProject.isPending
    ? (updateProject.variables.defaultPermissionMode ?? null)
    : defaultPermissionMode;

  return (
    <div className="py-2.5 first:pt-0 last:pb-0">
      <SettingsWithControl label="Default permission mode">
        <OptionPicker
          label="Default permission mode"
          value={pending ?? NOT_SET_VALUE}
          options={OPTIONS}
          align="end"
          disabled={updateProject.isPending}
          onChange={(value) => {
            const next = value === NOT_SET_VALUE ? null : value;
            if (next === defaultPermissionMode) return;
            updateProject.mutate({
              id: projectId,
              defaultPermissionMode: next,
            });
          }}
        />
      </SettingsWithControl>
    </div>
  );
}
