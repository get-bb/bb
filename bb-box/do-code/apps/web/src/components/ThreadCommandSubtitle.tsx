import { FolderGit2Icon, FolderIcon, GitBranchIcon } from "~/lib/icons";
import { ProjectFavicon, type ProjectFaviconProject } from "./ProjectFavicon";
import { ModelIcon } from "./chat/ModelIcon";
import { cn } from "~/lib/utils";

import { MiddleTruncate } from "~/components/common/MiddleTruncate";

export type ThreadCommandSubtitleVariant =
  | "favicon-workspace-harness"
  | "favicon-workspace"
  | "favicon-branch-harness";

const THREAD_COMMAND_SUBTITLE_VARIANT: ThreadCommandSubtitleVariant =
  "favicon-workspace-harness";

export const COMMAND_PALETTE_META_ICON_CLASS =
  "size-3 shrink-0 text-muted-foreground";

/** do-code: what stood between the parts of a subtitle as a dot is space alone. */
export function CommandPaletteMetaDot() {
  return <span aria-hidden className="w-1 shrink-0" />;
}

function WorkspaceIcon(props: {
  variant: ThreadCommandSubtitleVariant;
  isWorktree: boolean;
}) {
  if (props.isWorktree) {
    return (
      <FolderGit2Icon className={COMMAND_PALETTE_META_ICON_CLASS} aria-hidden />
    );
  }
  if (props.variant === "favicon-branch-harness") {
    return (
      <GitBranchIcon className={COMMAND_PALETTE_META_ICON_CLASS} aria-hidden />
    );
  }
  return <FolderIcon className={COMMAND_PALETTE_META_ICON_CLASS} aria-hidden />;
}

export function ThreadCommandSubtitle(props: {
  project: ProjectFaviconProject | null;
  projectTitle: string | null;
  environmentLabel?: string | null;
  branch: string | null;
  worktreePath: string | null;
  isCurrent: boolean;
  /** Whose initials stand for the thread's models, once they are known. */
  harnessName?: string | null;
  variant?: ThreadCommandSubtitleVariant;
  className?: string;
}) {
  const variant = props.variant ?? THREAD_COMMAND_SUBTITLE_VARIANT;
  const isWorktree =
    props.worktreePath != null && props.worktreePath.trim().length > 0;
  const showHarness =
    variant !== "favicon-workspace" && Boolean(props.harnessName);

  const projectLabel = props.projectTitle?.trim() || null;
  const branchLabel = props.branch?.trim() || null;

  if (!projectLabel && !branchLabel && !props.isCurrent && !showHarness) {
    return null;
  }

  return (
    <span
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-1 text-xs text-muted-foreground",
        props.className,
      )}
    >
      {projectLabel ? (
        <span className="inline-flex min-w-0 items-center gap-1">
          {props.project ? (
            <ProjectFavicon
              project={props.project}
              className="size-3 shrink-0"
            />
          ) : null}
          <span className="min-w-0 truncate">{projectLabel}</span>
          {props.environmentLabel ? (
            <>
              <CommandPaletteMetaDot />
              <span className="shrink-0">{props.environmentLabel}</span>
            </>
          ) : null}
        </span>
      ) : null}

      {branchLabel ? (
        <>
          {projectLabel ? <CommandPaletteMetaDot /> : null}
          <span className="inline-flex min-w-0 items-center gap-1">
            <WorkspaceIcon variant={variant} isWorktree={isWorktree} />
            <MiddleTruncate value={branchLabel} />
          </span>
        </>
      ) : null}

      {showHarness && props.harnessName ? (
        <>
          {projectLabel || branchLabel ? <CommandPaletteMetaDot /> : null}
          <ModelIcon
            fallbackName={props.harnessName}
            iconClassName="size-3 shrink-0 opacity-70"
          />
        </>
      ) : null}

      {props.isCurrent ? (
        <>
          {projectLabel || branchLabel || showHarness ? (
            <CommandPaletteMetaDot />
          ) : null}
          <span className="shrink-0">Current thread</span>
        </>
      ) : null}
    </span>
  );
}
