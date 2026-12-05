import { IconButton } from "@astryxdesign/core/IconButton";
import { InfoIcon, RotateCwIcon } from "~/lib/icons";

export function DiffFileStatus({
  error,
  truncated,
  retry,
}: {
  error: boolean;
  truncated: boolean;
  retry: () => void;
}) {
  if (!error && !truncated) return null;
  return (
    <IconButton
      label={error ? "Retry loading diff" : "Partial diff preview"}
      tooltip={
        error
          ? "Retry loading diff"
          : "This file is too large to show in full. Counts include all changes."
      }
      variant="ghost"
      size="sm"
      icon={
        error ? (
          <RotateCwIcon className="size-3.5" />
        ) : (
          <InfoIcon className="size-3.5" />
        )
      }
      onClick={(event) => {
        event.stopPropagation();
        if (error) retry();
      }}
    />
  );
}
