import { Icon } from "@bb/shared-ui/icon";
import { cn } from "@bb/shared-ui/lib/utils";
import {
  resolveWorkspaceOpenTargetIcon,
  type WorkspaceOpenTargetIconSource,
} from "./workspace-open-target-icon-source";

interface WorkspaceOpenTargetIconProps extends WorkspaceOpenTargetIconSource {
  className?: string;
}

export function WorkspaceOpenTargetIcon({
  className = "size-4",
  ...source
}: WorkspaceOpenTargetIconProps) {
  const { icon, imageUrl } = resolveWorkspaceOpenTargetIcon(source);

  if (imageUrl !== null) {
    return (
      <img
        alt=""
        className={cn(className, "shrink-0 rounded-sm")}
        draggable={false}
        src={imageUrl}
      />
    );
  }

  return (
    <span
      className={cn(
        className,
        "flex shrink-0 items-center justify-center text-muted-foreground",
      )}
    >
      <Icon name={icon} className="!size-3.5" aria-hidden />
    </span>
  );
}
