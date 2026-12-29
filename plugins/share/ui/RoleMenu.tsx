import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { Role } from "../people";

export const ROLES: readonly {
  readonly role: Role;
  readonly label: string;
  readonly detail: string;
}[] = [
  { role: "viewer", label: "Viewer", detail: "Can read." },
  {
    role: "editor",
    label: "Editor",
    detail: "Can write to agents, start threads and run commands.",
  },
  {
    role: "admin",
    label: "Admin",
    detail: "Can do everything here, and share it.",
  },
];

export const roleLabel = (role: Role): string =>
  ROLES.find((entry) => entry.role === role)!.label;

export function RoleMenu({
  role,
  label,
  disabled = false,
  none = "No role",
  onChoose,
  onRemove,
}: {
  role: Role | null;
  /** What it is for, for screen readers. */
  label: string;
  disabled?: boolean;
  /** Shown for someone without a role here. */
  none?: string;
  onChoose(role: Role): void;
  onRemove?: { label: string; run(): void };
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="shrink-0 justify-between gap-2"
          aria-label={label}
          disabled={disabled}
        >
          {role === null ? none : roleLabel(role)}
          <Icon name="ChevronDown" className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {ROLES.map((entry) => (
          <DropdownMenuItem
            key={entry.role}
            className="items-start"
            onSelect={() => onChoose(entry.role)}
          >
            <span className="min-w-0 flex-1">
              <span className="block">{entry.label}</span>
              <span className="block text-xs text-subtle-foreground">
                {entry.detail}
              </span>
            </span>
            <Icon
              name="Check"
              className={cn("size-3.5", role !== entry.role && "opacity-0")}
            />
          </DropdownMenuItem>
        ))}
        {onRemove === undefined ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onRemove.run}>
              {onRemove.label}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
