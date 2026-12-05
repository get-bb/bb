import {
  type ProviderApprovalDecision,
  type ProviderApprovalOption,
  type RuntimeRequestId,
} from "@bb-box/agents-shared/types";
import { memo } from "react";
import { EllipsisIcon, TriangleAlertIcon } from "~/lib/icons";
import { Button } from "@astryxdesign/core/Button";
import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import { IconButton } from "@astryxdesign/core/IconButton";
import { composerFloatingLayerProps } from "./composerEventScope";

interface ComposerPendingApprovalActionsProps {
  requestId: RuntimeRequestId;
  isResponding: boolean;
  disabled?: boolean;
  options?: ReadonlyArray<ProviderApprovalOption> | undefined;
  /** A page the person opens to answer (a service's sign-in): the main button opens it. */
  link?: { readonly url: string; readonly label: string } | undefined;
  onRespondToApproval: (
    requestId: RuntimeRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<unknown>;
}

const DEFAULT_APPROVAL_OPTIONS = [
  { decision: "cancel", label: "Cancel" },
  { decision: "decline", label: "Decline" },
  { decision: "acceptForSession", label: "Always allow this session" },
  { decision: "accept", label: "Approve" },
] satisfies ReadonlyArray<ProviderApprovalOption>;

export const ComposerPendingApprovalActions = memo(
  function ComposerPendingApprovalActions({
    requestId,
    isResponding,
    disabled = false,
    options = DEFAULT_APPROVAL_OPTIONS,
    link,
    onRespondToApproval,
  }: ComposerPendingApprovalActionsProps) {
    const primaryOptions = options.filter(
      (option) => option.decision === "decline" || option.decision === "accept",
    );
    const moreOptions = options.filter(
      (option) => option.decision !== "decline" && option.decision !== "accept",
    );

    return (
      <>
        {primaryOptions.map((option) => (
          <Button
            key={option.decision}
            size="sm"
            variant={option.decision === "accept" ? "primary" : "secondary"}
            label={option.label}
            {...(option.warning
              ? {
                  tooltip: option.warning,
                  icon: <TriangleAlertIcon className="size-3.5 shrink-0" />,
                }
              : {})}
            className="max-w-48"
            isDisabled={disabled || isResponding}
            onClick={() => {
              if (!disabled && !isResponding) {
                void onRespondToApproval(requestId, option.decision);
              }
            }}
          />
        ))}
        {link === undefined ? null : (
          // The request is settled by its plugin once the person has finished on that page.
          <Button
            size="sm"
            variant="primary"
            label={link.label}
            className="max-w-48"
            isDisabled={disabled}
            onClick={() => {
              if (!disabled)
                window.open(link.url, "_blank", "noopener,noreferrer");
            }}
          />
        )}
        {moreOptions.length > 0 ? (
          <DropdownMenu
            presentation="adaptive"
            {...composerFloatingLayerProps}
            placement="above"
            alignment="end"
            menuWidth="max-content"
            renderTrigger={(triggerProps) => (
              <IconButton
                {...triggerProps}
                size="sm"
                variant="secondary"
                label="More approval options"
                isDisabled={disabled || isResponding}
                icon={<EllipsisIcon className="size-4" />}
              />
            )}
            items={moreOptions.map((option) => ({
              id: option.decision,
              isDisabled: disabled || isResponding,
              label: option.label,
              ...(option.warning
                ? { icon: TriangleAlertIcon, description: option.warning }
                : {}),
              onClick: () => {
                if (!disabled && !isResponding)
                  void onRespondToApproval(requestId, option.decision);
              },
            }))}
          />
        ) : null}
      </>
    );
  },
);
