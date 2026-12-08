import {
  getFileChangeAction,
  type FileChangeAction,
  type FileChangeDiffInput,
} from "@bb/text-utils";
import {
  formatTimelinePath,
  type TimelinePathDisplayMode,
} from "./timeline-path-display.js";

interface FormatFileChangePathArgs {
  change: FileChangeDiffInput;
  mode: TimelinePathDisplayMode;
}

export function getFileChangeActionPastTense(action: FileChangeAction): string {
  switch (action) {
    case "created":
      return "Created";
    case "deleted":
      return "Deleted";
    case "renamed":
      return "Renamed";
    case "edited":
      return "Edited";
  }
}

export function getFileChangeActionPresentTense(
  action: FileChangeAction,
): string {
  switch (action) {
    case "created":
      return "Creating";
    case "deleted":
      return "Deleting";
    case "renamed":
      return "Renaming";
    case "edited":
      return "Editing";
  }
}

export function getFileChangeActionInfinitive(
  action: FileChangeAction,
): string {
  switch (action) {
    case "created":
      return "create";
    case "deleted":
      return "delete";
    case "renamed":
      return "rename";
    case "edited":
      return "edit";
  }
}

export function formatFileChangePath({
  change,
  mode,
}: FormatFileChangePathArgs): string {
  const sourcePath = formatTimelinePath({ path: change.path, mode });
  if (!change.movePath) {
    return sourcePath;
  }
  if (getFileChangeAction(change) === "edited") {
    return formatTimelinePath({ path: change.movePath, mode });
  }
  return `${sourcePath} -> ${formatTimelinePath({
    path: change.movePath,
    mode,
  })}`;
}
