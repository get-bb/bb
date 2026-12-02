// do-code: what a thread's details card says: where the thread works (the machine, the
// repository and the directory) as rows of its first section; then, in its second, the branch,
// the thread's pull requests and what it changed, which opens the diff. All of it is what the
// page already follows: the thread's shell, and the status of its place that the header and
// the diff tab read.
import { formatDiffCount } from "~/model/diffCount";
import { scopeThreadRef } from "~/model/environment";
import type { ThreadId } from "@do-code/shared/types";
import { FileDiffIcon, FolderIcon, GitBranchIcon, ServerIcon } from "~/lib/icons";
import type { ReactNode } from "react";

import { parseDoCodePlace } from "../../doCodePlace";
import { useOpenPrLink } from "../../lib/openPullRequestLink";
import { cn } from "../../lib/utils";
import { useThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { repositoryStatusAtom } from "../../state/vcs";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import { ThreadDetailsSection } from "../chat/ThreadDetailsSection";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
  THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
} from "../chat/threadDetailsPanelStyles";
import { ThreadPullRequestsMiniList } from "../ThreadStatusIndicators";
import { MiddleTruncate } from "~/components/common/MiddleTruncate";
import { RepositoryTile } from "./RepositoryTile";

/** A row that says something and does nothing: an icon, then the words. */
function Fact(props: { icon: ReactNode; label: string; value: string; name: string }) {
  return (
    <div
      className={cn("flex items-center", THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS)}
      aria-label={`${props.label}: ${props.value}`}
      title={props.value}
      data-thread-detail={props.name}
    >
      {props.icon}
      <span className="flex min-w-0 flex-1">
        <MiddleTruncate value={props.value} showTitle={false} />
      </span>
    </div>
  );
}

// The card is narrow: four-digit counts beside "Changes" would not fit, so a thousand or
// more is said short (1.3K), and in full in the counts' title.
const CARD_COUNT_FORMAT = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});
function formatCardCount(count: number): string {
  return count < 1000 ? formatDiffCount(count) : CARD_COUNT_FORMAT.format(count);
}

type Density = "full" | "compact" | "essential";

/** The machine, the repository and the directory: rows of the card's first section. */
export function ThreadPlaceRows(props: { threadId: ThreadId; density: Density }) {
  const thread = useThreadShell(scopeThreadRef(props.threadId));
  const place = parseDoCodePlace(thread?.worktreePath);
  const repository = thread?.doCodeRepository ?? null;
  const folded = props.density === "essential";

  if (place === null) {
    return (
      <div
        className={cn(
          "flex items-center text-muted-foreground",
          THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
        )}
        data-thread-detail="no-machine"
      >
        <ServerIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
        <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>No machine yet</span>
      </div>
    );
  }
  return (
    <>
      <Fact
        name="machine"
        label="Machine"
        value={place.machine}
        icon={<ServerIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />}
      />
      {repository !== null && !folded ? (
        <Fact
          name="repository"
          label="Repository"
          value={repository}
          icon={<RepositoryTile name={repository} className="size-4 shrink-0" />}
        />
      ) : null}
      {/* The directory, unless it is the repository's own folder, which the row above names. */}
      {!folded &&
      !(repository !== null && place.path?.split("/").filter(Boolean).at(-1) === repository) ? (
        <Fact
          name="directory"
          label="Directory"
          value={place.path ?? "~"}
          icon={<FolderIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />}
        />
      ) : null}
    </>
  );
}

/** The branch, the thread's pull requests and what it changed: a section of its own, or none. */
export function ThreadSourceControl(props: {
  threadId: ThreadId;
  density: Density;
  onOpenChanges?: (() => void) | undefined;
}) {
  const threadRef = scopeThreadRef(props.threadId);
  const thread = useThreadShell(threadRef);
  // As the pull-requests panel opens them: beside the thread, or with a modifier in the browser.
  const openPrLink = useOpenPrLink(threadRef);
  const status = useEnvironmentQuery(
    thread?.worktreePath ? repositoryStatusAtom(thread.worktreePath) : null,
  ).data;
  const branch = thread?.branch ?? null;
  const pullRequests = thread?.pullRequests ?? [];
  // As the diff tab counts them: everything the thread changed against its base.
  const changes = status?.repository === true ? status : null;
  const folded = props.density === "essential";

  if (thread?.worktreePath == null) return null;
  if (branch === null && pullRequests.length === 0 && changes === null) return null;
  return (
    <ThreadDetailsSection
      headingId="thread-details-source-control-heading"
      title="Source control"
      showHeading={false}
    >
      <div className="flex flex-col">
        {branch !== null ? (
          <Fact
            name="branch"
            label="Branch"
            value={branch}
            icon={<GitBranchIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />}
          />
        ) : null}
        {pullRequests.length > 0 && !folded ? (
          <div className="px-1.5 py-1 text-xs" data-thread-detail="pull-requests">
            <ThreadPullRequestsMiniList
              pullRequests={pullRequests}
              onOpenPullRequest={(event, url) => openPrLink(event, url, threadRef)}
            />
          </div>
        ) : null}
        {changes !== null ? (
          <ThreadDetailsControl
            part="row"
            disabled={!props.onOpenChanges}
            onClick={props.onOpenChanges}
            data-thread-detail="changes"
          >
            <FileDiffIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
            <span
              className={cn("min-w-0 flex-1 truncate text-left", THREAD_DETAILS_PANEL_LABEL_CLASS)}
            >
              Changes
            </span>
            <span
              className="flex shrink-0 items-center gap-1 font-mono text-xs tabular-nums"
              title={`+${formatDiffCount(changes.added)} -${formatDiffCount(changes.removed)}`}
            >
              <span className="text-success">+{formatCardCount(changes.added)}</span>
              <span className="text-destructive">-{formatCardCount(changes.removed)}</span>
            </span>
          </ThreadDetailsControl>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
