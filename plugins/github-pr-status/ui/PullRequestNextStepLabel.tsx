import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  PULL_REQUEST_NEXT_STEP_TONE_CLASS,
  type PullRequestNextStep,
} from "./display";

export function PullRequestNextStepLabel({
  nextStep,
  className,
}: {
  nextStep: PullRequestNextStep;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "flex min-w-0 items-center gap-1",
        PULL_REQUEST_NEXT_STEP_TONE_CLASS[nextStep.tone],
        className,
      )}
    >
      {nextStep.icon ? (
        <ActivityMotion
          motion="shine"
          active={nextStep.running}
          icon={nextStep.icon}
          iconClassName="size-3 shrink-0"
          aria-hidden
        />
      ) : null}
      <ActivityMotion
        motion="shine"
        active={nextStep.running}
        className="min-w-0 truncate"
      >
        {nextStep.label}
      </ActivityMotion>
    </span>
  );
}
