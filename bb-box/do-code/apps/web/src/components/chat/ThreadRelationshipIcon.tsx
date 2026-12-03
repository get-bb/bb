import { BotIcon, type AppIcon } from "~/lib/icons";
import { cn } from "../../lib/utils";
import { ModelIcon } from "./ModelIcon";
import { DO_CODE_PROVIDER_NAME } from "../../models";

export function threadRelationshipStatusLabel(status: string | null): string {
  switch (status) {
    case "preparing":
    case "starting":
      return "Starting";
    case "running":
    case "in_progress":
      return "Running";
    case "pending":
    case "queued":
      return "Queued";
    case "waiting":
    case "blocked":
      return "Waiting";
    case "completed":
      return "Done";
    case "failed":
    case "error":
      return "Failed";
    case "cancelled":
    case "interrupted":
      return "Stopped";
    case "rolled_back":
      return "Reverted";
    case "resolved_native":
      return "Resolved (native)";
    case "resolved_portable":
      return "Resolved (portable)";
    case "consumed":
      return "Consumed";
    case "superseded":
      return "Superseded";
    case "idle":
      return "Idle";
    default:
      return "Unknown";
  }
}

export function ThreadRelationshipIcon({
  showModel,
  modelSlug,
  status,
  fallbackIcon: FallbackIcon = BotIcon,
}: {
  /** Draw the model's maker (a sub-thread's row), else `fallbackIcon`. */
  showModel: boolean;
  /** do-code: the sub-thread's model, whose maker the icon is (ModelIcon). */
  modelSlug?: string | null | undefined;
  status: string | null;
  fallbackIcon?: AppIcon;
}) {
  const iconClassName = "size-4 shrink-0 text-muted-foreground";
  return (
    <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
      {showModel ? (
        <ModelIcon
          fallbackName={DO_CODE_PROVIDER_NAME}
          model={modelSlug}
          iconClassName={iconClassName}
          className="z-auto"
        />
      ) : (
        <FallbackIcon className={iconClassName} />
      )}
      <span
        className={cn(
          "absolute -bottom-1 -right-1 size-2 rounded-full border-2 border-card",
          status === "running" ||
            status === "in_progress" ||
            status === "pending" ||
            status === "waiting"
            ? "bg-info"
            : status === "failed" || status === "error"
              ? "bg-destructive"
              : status === "completed"
                ? "bg-success"
                : "bg-muted-foreground/45",
        )}
        aria-hidden="true"
      />
    </span>
  );
}
