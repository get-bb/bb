import { requiredPluginReason } from "@bb/domain";
import { Switch } from "@bb/shared-ui/switch";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb/shared-ui/tooltip";
import type { PluginListItem } from "@/hooks/queries/plugin-settings-queries";

export function PluginEnabledSwitch({
  plugin,
  enabled,
  pending,
  label,
  className,
  onChange,
}: {
  plugin: Pick<PluginListItem, "id" | "provenance">;
  enabled: boolean;
  pending: boolean;
  label: string;
  className?: string;
  onChange: (enabled: boolean) => void;
}) {
  const required = enabled ? requiredPluginReason(plugin) : null;
  if (required === null) {
    return (
      <Switch
        className={className}
        checked={enabled}
        disabled={pending}
        onCheckedChange={onChange}
        aria-label={`${enabled ? "Disable" : "Enable"} ${label}`}
      />
    );
  }
  return (
    <TooltipProvider delayDuration={250}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Switch
            className={cn("cursor-not-allowed opacity-50", className)}
            checked
            aria-disabled
            aria-label={`${label} is always on`}
          />
        </TooltipTrigger>
        <TooltipContent className="max-w-64">{required}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
