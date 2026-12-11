import { createContext, useContext, type ReactNode } from "react";
import { Button } from "@bb/shared-ui/button";
import {
  COARSE_POINTER_COMPACT_ICON_SIZE_CLASS,
  COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS,
  COARSE_POINTER_TEXT_SM_CLASS,
} from "@bb/shared-ui/coarse-pointer-sizing";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@bb/shared-ui/dropdown-menu";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  WorktreeIcon,
  WorktreeLabel,
  WorktreeState,
  spansMachines,
  worktreeTitle,
  type Worktree,
  type WorktreeTallies,
} from "../worktrees.js";
import { DIFF_TOOLBAR_CHROME_CLASS } from "./panel-chrome.js";

const ToolbarLeadingContext = createContext<ReactNode>(null);

export const DiffToolbarLeadingProvider = ToolbarLeadingContext.Provider;

export function useDiffToolbarLeading(): ReactNode {
  return useContext(ToolbarLeadingContext);
}

export function DiffToolbarLeadingRow() {
  const leading = useDiffToolbarLeading();
  if (leading === null) return null;
  return (
    <div className={cn(DIFF_TOOLBAR_CHROME_CLASS, "px-4 pt-3")}>{leading}</div>
  );
}

export function WorktreeSelector({
  worktrees,
  tallies,
  value,
  onChange,
}: {
  worktrees: readonly Worktree[];
  tallies: WorktreeTallies;
  value: Worktree;
  onChange: (environmentId: string) => void;
}) {
  const showMachine = spansMachines(worktrees);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label="Worktree"
          data-git-diff-worktree-selector
          className={cn(
            "h-8 w-full min-w-0 justify-between gap-2 rounded-lg border border-border bg-transparent px-2.5 font-normal max-md:pointer-coarse:h-10",
            COARSE_POINTER_TEXT_SM_CLASS,
          )}
        >
          <span className="flex min-w-0 items-center gap-2">
            <WorktreeIcon worktree={value} />
            <WorktreeLabel worktree={value} showMachine={showMachine} />
          </span>
          <Icon
            name="ChevronDown"
            className={cn(
              COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS,
              "text-muted-foreground",
            )}
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="min-w-[max(var(--radix-dropdown-menu-trigger-width),18rem)]"
      >
        <DropdownMenuLabel>Worktrees</DropdownMenuLabel>
        {worktrees.map((worktree) => (
          <DropdownMenuItem
            key={worktree.id}
            onSelect={() => onChange(worktree.id)}
            title={worktreeTitle(worktree)}
            className="flex items-center gap-2"
          >
            <WorktreeIcon worktree={worktree} />
            <span className="flex min-w-0 flex-1">
              <WorktreeLabel worktree={worktree} showMachine={showMachine} />
            </span>
            <WorktreeState
              worktree={worktree}
              tally={tallies.get(worktree.id)}
              showFiles
            />
            <Icon
              name="Check"
              className={cn(
                COARSE_POINTER_COMPACT_ICON_SIZE_CLASS,
                worktree.id === value.id ? "opacity-100" : "opacity-0",
              )}
            />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
