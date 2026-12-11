import type { ReactNode } from "react";
import { Icon } from "./icon";
import { cn } from "../../lib/utils";
import { COARSE_POINTER_ICON_SIZE_CLASS } from "./coarse-pointer-sizing";
import { Button } from "./button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import { SettingsWithControl } from "./settings-section";

export interface ChoiceDropdownOption {
  key: string;
  title: string;
  description: string;
  disabled?: boolean;
}

export function ChoiceDropdownSetting({
  label,
  description,
  triggerAriaLabel,
  options,
  selected,
  onSelect,
  disabled = false,
  children,
}: {
  label: string;
  description: ReactNode;
  triggerAriaLabel: string;
  options: readonly ChoiceDropdownOption[];
  selected: Pick<ChoiceDropdownOption, "key" | "title">;
  onSelect: (key: string) => void;
  disabled?: boolean;
  children?: ReactNode;
}) {
  return (
    <SettingsWithControl label={label} description={description}>
      <div className="flex w-full min-w-0 items-center gap-2 @min-[36rem]/settings:w-auto">
        {children === undefined || children === null ? null : (
          <div className="order-last flex shrink-0 items-center gap-2 @min-[36rem]/settings:order-none">
            {children}
          </div>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className="min-w-0 flex-1 justify-between @min-[36rem]/settings:w-40 @min-[36rem]/settings:flex-none"
              aria-label={triggerAriaLabel}
              disabled={disabled}
            >
              <span className="min-w-0 truncate">{selected.title}</span>
              <Icon
                name="ChevronDown"
                className="size-3.5 text-muted-foreground"
              />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            {options.map((option) => (
              <DropdownMenuItem
                key={option.key}
                disabled={option.disabled}
                onSelect={() => onSelect(option.key)}
                className="flex items-start gap-2"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-medium text-foreground">
                    {option.title}
                  </span>
                  <span className="whitespace-normal break-words text-xs text-muted-foreground">
                    {option.description}
                  </span>
                </span>
                <Icon
                  name="Check"
                  className={cn(
                    "ml-auto mt-0.5",
                    selected.key !== option.key && "opacity-0",
                    COARSE_POINTER_ICON_SIZE_CLASS,
                  )}
                />
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </SettingsWithControl>
  );
}
