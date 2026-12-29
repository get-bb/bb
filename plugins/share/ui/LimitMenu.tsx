import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { Shared } from "../people";

type Limit = Shared["machines"][number]["maxPermissionMode"];

const LIMITS: readonly { readonly limit: Limit; readonly label: string }[] = [
  { limit: null, label: "No extra limit" },
  { limit: "auto", label: "Approve for me at most" },
  { limit: "accept-edits", label: "Accept Edits at most" },
];

/** The most that agents may do on a machine when others write to them. */
export function LimitMenu({
  limit,
  label,
  disabled,
  onChoose,
}: {
  limit: Limit;
  label: string;
  disabled: boolean;
  onChoose(limit: Limit): void;
}) {
  const shown =
    LIMITS.find((entry) => entry.limit === limit)?.label ?? LIMITS[0]!.label;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0 gap-2 text-subtle-foreground"
          aria-label={label}
          disabled={disabled}
        >
          {shown}
          <Icon name="ChevronDown" className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {LIMITS.map((entry) => (
          <DropdownMenuItem
            key={entry.label}
            onSelect={() => onChoose(entry.limit)}
          >
            <span className="min-w-0 flex-1">{entry.label}</span>
            <Icon
              name="Check"
              className={cn("size-3.5", limit !== entry.limit && "opacity-0")}
            />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
