import { useMemo } from "react";
import { OptionPicker, type PickerOption } from "@bb/shared-ui/option-picker";
import type { ThreadWorktree } from "@/lib/thread-worktrees";

interface WorktreePickerProps {
  onChange: (worktreeId: string) => void;
  selectedId: string | null;
  worktrees: readonly ThreadWorktree[];
}

export function WorktreePicker({
  onChange,
  selectedId,
  worktrees,
}: WorktreePickerProps) {
  const options = useMemo<readonly PickerOption<string>[]>(
    () =>
      worktrees.map((worktree) => ({
        value: worktree.id,
        label: worktree.tag,
        ...(worktree.unavailableLabel === null
          ? {}
          : { disabled: true, disabledReason: worktree.unavailableLabel }),
      })),
    [worktrees],
  );
  const selected =
    worktrees.find((worktree) => worktree.id === selectedId) ?? worktrees[0];
  if (selected === undefined) return null;
  return (
    <div
      data-new-tab-worktree-picker=""
      className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground"
    >
      <span className="shrink-0">Files and terminals in</span>
      <OptionPicker
        align="end"
        label="Worktree"
        value={selected.id}
        options={options}
        onChange={onChange}
        muted
        className="h-6 min-w-0 max-w-64 px-1.5 text-xs"
        contentClassName="max-w-96"
      />
    </div>
  );
}
