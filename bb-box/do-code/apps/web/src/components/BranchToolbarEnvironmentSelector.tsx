import { memo } from "react";

import { type EnvironmentOption } from "./BranchToolbar.logic";
import { ComposerContextLabel } from "./ComposerContextLabel";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { Tooltip } from "@astryxdesign/core/Tooltip";

interface BranchToolbarEnvironmentSelectorProps {
  availableEnvironments: readonly EnvironmentOption[];
}

/** do-code: there is one server, so the strip only says where the thread runs. */
export const BranchToolbarEnvironmentSelector = memo(
  function BranchToolbarEnvironmentSelector({
    availableEnvironments,
  }: BranchToolbarEnvironmentSelectorProps) {
    const activeEnvironment = availableEnvironments[0] ?? null;
    // The static label keeps a control's height, so the strip under the composer keeps its height
    // whenever this label is the only thing in it.
    const lockedRow = (
      <span
        className="inline-flex h-7 min-w-0 max-w-full items-center gap-1 px-1.75 font-normal text-muted-foreground text-xs"
        data-composer-context-control
      >
        <EnvironmentMachineIcon
          kind={activeEnvironment?.machine ?? "server"}
          className="size-3 shrink-0"
        />
        <ComposerContextLabel>
          {activeEnvironment?.label ?? "Run on"}
        </ComposerContextLabel>
      </span>
    );
    return (
      <Tooltip content={activeEnvironment?.label ?? "Run on"}>
        {lockedRow}
      </Tooltip>
    );
  },
);
