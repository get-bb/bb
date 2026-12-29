import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import type { Machine } from "../people";

export interface MachineChoice extends Machine {
  checked: boolean;
  fixed: boolean;
  detail?: string;
}

export function MachinesMenu({
  choices,
  label,
  busy = false,
  onChoose,
}: {
  choices: readonly MachineChoice[];
  label: string;
  busy?: boolean;
  onChoose(hostIds: string[]): void;
}) {
  const checked = choices.filter((choice) => choice.checked);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-w-0 max-w-40 shrink-0 justify-between gap-2"
          aria-label={label}
        >
          <span className="truncate">
            {checked.length === 0
              ? "No machines"
              : checked.length === 1
                ? checked[0]!.name
                : `${checked.length} machines`}
          </span>
          <Icon name="ChevronDown" className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="text-xs font-normal text-subtle-foreground">
          Machines for the agents in this thread
        </DropdownMenuLabel>
        {choices.map((choice) => (
          <DropdownMenuCheckboxItem
            key={choice.id}
            checked={choice.checked}
            disabled={busy || choice.fixed}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={(next) =>
              onChoose(
                choices
                  .filter(({ checked, fixed, id }) =>
                    id === choice.id ? next === true : checked && !fixed,
                  )
                  .map(({ id }) => id),
              )
            }
          >
            <span className="min-w-0">
              <span className="block truncate">{choice.name}</span>
              {choice.detail === undefined ? null : (
                <span className="block text-xs text-subtle-foreground">
                  {choice.detail}
                </span>
              )}
            </span>
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
