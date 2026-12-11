import type { TimelineConversationTurnRequest } from "@bb/server-contract";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { Icon, type IconName } from "@bb/shared-ui/icon";
import { turnRequestLabel } from "@bb/client-core";

interface TurnRequestLabelProps {
  turnRequest: TimelineConversationTurnRequest;
  icon?: IconName;
}

export function TurnRequestLabel({
  turnRequest,
  icon = "CornerDownRight",
}: TurnRequestLabelProps) {
  const label = turnRequestLabel(turnRequest);
  if (label === null) {
    return null;
  }
  const isPendingSteer =
    turnRequest.kind === "steer" && turnRequest.status === "pending";
  return (
    <ActivityMotion
      motion="shine"
      active={isPendingSteer}
      className="shrink-0 whitespace-nowrap text-xs leading-none text-muted-foreground"
    >
      <Icon name={icon} className="mr-1 inline-block size-3 align-middle" />
      {label}
    </ActivityMotion>
  );
}
