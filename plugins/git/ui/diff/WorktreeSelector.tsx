import { experimental_useEnvironment as useEnvironment } from "@get-bb/plugin-sdk/app";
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
  DropdownMenuTrigger,
} from "@bb/shared-ui/dropdown-menu";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import { DIFF_TOOLBAR_CHROME_CLASS } from "./panel-chrome.js";

export function resolveShownWorktree(
  environmentIds: readonly string[],
  picked: string | null,
): string | null {
  if (picked !== null && environmentIds.includes(picked)) return picked;
  return environmentIds[0] ?? null;
}

function WorktreeName({ environmentId }: { environmentId: string }) {
  const { environment } = useEnvironment(environmentId);
  const name = environment?.workspaceTag ?? environmentId;
  return (
    <span className="truncate" title={environment?.path ?? name}>
      {name}
    </span>
  );
}

export function WorktreeSelector({
  environmentIds,
  value,
  onChange,
}: {
  environmentIds: readonly string[];
  value: string;
  onChange: (environmentId: string) => void;
}) {
  return (
    <div
      className={cn(DIFF_TOOLBAR_CHROME_CLASS, "px-4 pt-3")}
      data-git-diff-worktree-selector
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Worktree"
            className={cn(
              "h-8 w-full min-w-0 justify-between gap-2 rounded-lg border border-border bg-transparent px-2.5 font-normal max-md:pointer-coarse:h-10",
              COARSE_POINTER_TEXT_SM_CLASS,
            )}
          >
            <span className="flex min-w-0 items-center gap-2">
              <Icon
                name="GitBranch"
                className={cn(
                  COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS,
                  "text-muted-foreground",
                )}
              />
              <WorktreeName environmentId={value} />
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
          className="min-w-[var(--radix-dropdown-menu-trigger-width)]"
        >
          {environmentIds.map((environmentId) => (
            <DropdownMenuItem
              key={environmentId}
              onSelect={() => onChange(environmentId)}
              className="flex items-center justify-between gap-2"
            >
              <WorktreeName environmentId={environmentId} />
              <Icon
                name="Check"
                className={cn(
                  COARSE_POINTER_COMPACT_ICON_SIZE_CLASS,
                  environmentId === value ? "opacity-100" : "opacity-0",
                )}
              />
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
