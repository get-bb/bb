import type { RunId } from "@bb-box/agents-shared/types";
import { GaugeIcon } from "~/lib/icons";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";

/**
 * A run stopped at its model's usage limit. Agents says no reset time (a row's runtime has
 * none), so there is nothing to schedule or snooze until: the banner says to retry by hand.
 */
export function usageLimitRecoveryBannerItem(props: {
  runId: RunId;
}): ComposerBannerStackItem {
  return {
    id: `usage-limit-recovery:${props.runId}`,
    variant: "warning",
    priority: "urgent",
    icon: <GaugeIcon />,
    title: "Usage limit reached",
    description: "Reset time unavailable; retry manually",
    actions: null,
  };
}
