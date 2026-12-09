import { memo } from "react";
import { Button } from "@bb/shared-ui/button";
import {
  OPTION_BASE_CLASS_NAME,
  OPTION_INTERACTIVE_CLASS_NAME,
  OPTION_MUTED_CLASS_NAME,
  OptionDisplay,
} from "@bb/shared-ui/option-display";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { Icon, type IconName } from "@bb/shared-ui/icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@bb/shared-ui/tooltip";
import { cn } from "@bb/shared-ui/lib/utils";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@bb/shared-ui/chrome-style-tokens";
import type { WorkspaceCheckoutDisplay } from "@bb/shared-ui/lib/workspace-checkout-display";
import {
  MachineLabel,
  type MachineLabelHost,
} from "@/components/machines/MachineLabel";
import type { MachineProviderPresentation } from "@/components/plugin/MachineProviderIcon";

const CHECKOUT_CHIP_BASE_CLASS_NAME =
  "flex min-w-0 flex-1 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground";
const CHECKOUT_CHIP_BUTTON_CLASS_NAME = `${CHECKOUT_CHIP_BASE_CLASS_NAME} cursor-pointer transition-colors hover:bg-state-hover hover:text-foreground`;

export function ThreadDetailsButton({
  icon,
  label,
  onOpenDetails,
}: {
  icon: IconName;
  label: string;
  onOpenDetails: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={`Thread details: ${label}`}
      onClick={onOpenDetails}
      className={cn(
        OPTION_BASE_CLASS_NAME,
        OPTION_INTERACTIVE_CLASS_NAME,
        OPTION_MUTED_CLASS_NAME,
        "h-6 max-md:pointer-coarse:h-11 max-md:pointer-coarse:px-2",
      )}
    >
      <Icon name={icon} className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 truncate">{label}</span>
    </Button>
  );
}

interface ThreadEnvironmentSummaryProps {
  projectName?: string;
  environmentLabel?: string;
  environmentCompactLabel?: string;
  environmentIcon?: IconName;
  environmentProviderName?: string;
  environmentHost?: MachineLabelHost;
  environmentMachineProvider?: MachineProviderPresentation | null;
  environmentCheckout?: WorkspaceCheckoutDisplay;
  onCreateNewThreadInEnvironment?: () => void;
}

export const ThreadEnvironmentSummary = memo(function ThreadEnvironmentSummary({
  projectName,
  environmentLabel,
  environmentCompactLabel,
  environmentIcon,
  environmentProviderName,
  environmentHost,
  environmentMachineProvider,
  environmentCheckout,
  onCreateNewThreadInEnvironment,
}: ThreadEnvironmentSummaryProps) {
  if (
    !projectName &&
    !environmentLabel &&
    !environmentHost &&
    !environmentCheckout &&
    !onCreateNewThreadInEnvironment
  ) {
    return null;
  }

  const checkoutCopyValue = environmentCheckout?.copyValue ?? null;
  return (
    <div className="flex min-w-0 max-w-full items-center gap-2 pr-1.5">
      {projectName ? (
        <OptionDisplay
          label="Project"
          value={projectName}
          compactValue={projectName}
          leading={<Icon name="Folder" className="size-4 shrink-0" />}
          className="h-6 min-w-0 max-w-[10rem] shrink"
        />
      ) : null}
      {environmentHost ? (
        <MachineLabel
          host={environmentHost}
          machineProvider={environmentMachineProvider}
          className="h-6 w-fit max-w-full shrink px-1 text-xs leading-tight text-muted-foreground"
          iconClassName="size-4"
        />
      ) : environmentLabel ? (
        <div className="inline-flex h-6 w-fit max-w-full min-w-0 shrink items-center justify-start gap-1.5 px-1 text-xs leading-tight text-muted-foreground">
          {environmentIcon &&
          environmentProviderName &&
          environmentProviderName !== environmentLabel ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  role="img"
                  tabIndex={0}
                  aria-label={environmentProviderName}
                  className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                >
                  <Icon name={environmentIcon} className="size-4" />
                </span>
              </TooltipTrigger>
              <TooltipContent>{environmentProviderName}</TooltipContent>
            </Tooltip>
          ) : environmentIcon ? (
            <ActivityMotion
              motion="spin"
              active={environmentIcon === "Loading"}
              icon={environmentIcon}
              className="shrink-0"
              iconClassName="size-4"
            />
          ) : null}
          <OptionDisplay
            label="Environment"
            value={environmentLabel}
            compactValue={environmentCompactLabel}
            className="h-6 min-w-0 shrink px-0"
          />
        </div>
      ) : null}
      {environmentCheckout && checkoutCopyValue !== null ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-promptbox-hide-branch-compact=""
              className={CHECKOUT_CHIP_BUTTON_CLASS_NAME}
              onClick={() => {
                void copyToClipboardWithToast(checkoutCopyValue, {
                  successMessage:
                    environmentCheckout.copySuccessMessage ?? "Value copied",
                  errorMessage:
                    environmentCheckout.copyErrorMessage ??
                    "Failed to copy value",
                });
              }}
            >
              <Icon name="GitBranch" className="size-3.5 shrink-0" />
              <span className="truncate">{environmentCheckout.label}</span>
            </button>
          </TooltipTrigger>
          <TooltipContent>{environmentCheckout.title}</TooltipContent>
        </Tooltip>
      ) : environmentCheckout ? (
        <span
          data-promptbox-hide-branch-compact=""
          className={CHECKOUT_CHIP_BASE_CLASS_NAME}
          title={environmentCheckout.title}
        >
          <Icon name="GitBranch" className="size-3.5 shrink-0" />
          <span className="truncate">{environmentCheckout.label}</span>
        </span>
      ) : null}
      {onCreateNewThreadInEnvironment ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="New thread in this environment"
              onClick={onCreateNewThreadInEnvironment}
              className={cn(
                "-ml-1 inline-flex cursor-pointer shrink-0 items-center justify-center rounded-md px-1 py-0.5 transition-colors hover:bg-state-hover",
                CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
              )}
            >
              <Icon name="MessageSquarePlus" className="size-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent>New thread in this environment</TooltipContent>
        </Tooltip>
      ) : null}
    </div>
  );
});
