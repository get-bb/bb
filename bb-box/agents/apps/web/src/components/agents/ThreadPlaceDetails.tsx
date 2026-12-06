// agents: what a thread's details card says: where the thread works (the computer, the
// repository and the directory) as rows of its first section; then, in its second, the branch,
// the thread's pull requests and what it changed, which opens the diff. All of it is what the
// page already follows: the thread's shell, and the status of its place that the header and
// the diff tab read.
import { formatDiffCount } from "~/model/diffCount";
import { scopeThreadRef } from "~/model/environment";
import type { ThreadId } from "@bb-box/agents-shared/types";
import {
  FileDiffIcon,
  FolderIcon,
  GitBranchIcon,
  ServerIcon,
} from "~/lib/icons";
import type { ReactNode } from "react";

import { parseAgentsPlace } from "../../agentsPlace";
import { thisPage } from "../../page";
import { useApiQuery } from "./api";
import { openComputers } from "./openComputers";
import {
  threadCardIsEmpty,
  threadComputerOf,
  type LostMachine,
  type Machine,
} from "./MachinesModel";
import {
  accessOf,
  asksAsCreator,
  knownCreator,
  usePeople,
} from "./people/store";
import { useOpenPrLink } from "../../lib/openPullRequestLink";
import { cn } from "../../lib/utils";
import { useThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useComputersSeen } from "../../state/computers";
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
import { ComposerSurface } from "../chat/ComposerSurface";
import { RepositoryTile } from "./RepositoryTile";

/** A row that says something and does nothing: an icon, then the words, and a line under. */
function Fact(props: {
  icon: ReactNode;
  label: string;
  value: string;
  name: string;
  detail?: string | null;
  /** Under the line: something to do about what the row says. */
  after?: ReactNode;
}) {
  const detail = props.detail ?? null;
  return (
    <div
      className={cn(
        "flex",
        THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
        // A second line: the row grows to hold it, the icon beside the first.
        detail === null
          ? "items-center"
          : "h-auto items-start py-2 sm:h-auto [&>svg]:mt-px",
      )}
      aria-label={`${props.label}: ${props.value}${detail === null ? "" : `. ${detail}`}`}
      title={props.value}
      data-thread-detail={props.name}
    >
      {props.icon}
      <span className="flex min-w-0 flex-1 flex-col">
        <MiddleTruncate value={props.value} showTitle={false} />
        {detail === null ? null : (
          <span
            className="mt-1 text-xs leading-snug text-muted-foreground"
            data-thread-detail-line
          >
            {detail}
          </span>
        )}
        {props.after}
      </span>
    </div>
  );
}

/** A quiet link under a row's words. */
function ComputersLink({
  open,
  children,
}: {
  readonly open: () => void;
  readonly children: string;
}) {
  return (
    <button
      type="button"
      className="mt-1 self-start text-xs leading-snug text-muted-foreground underline underline-offset-2 hover:text-foreground"
      data-thread-detail-link="computers"
      onClick={open}
    >
      {children}
    </button>
  );
}

type Current = {
  machine: Machine | null;
  cwd: string | null;
  home: string | null;
  /** Set where the thread's computer was removed or is no longer shared with its creator. */
  lost?: LostMachine | null;
};

/**
 * The computer the thread works on, as the backend tells its creator (`machines.current`):
 * asked when the card opens, again when what the thread tracked moves, and again when Machines
 * says one of the person's computers changed (`useComputersSeen`: renamed, no longer shared,
 * made read-only, removed). Only the creator may ask; whoever else reads the thread is never
 * asked for it.
 */
function useThreadComputer(
  threadId: ThreadId,
  tracked: string | null,
  place: string | null,
) {
  const people = usePeople();
  const reads = accessOf(people, threadId) === "read";
  // Asked only for a thread listed as theirs: one that has just left the list (made private as
  // a teammate looks at it) is not theirs to ask about.
  const asks = knownCreator(people, threadId);
  const seen = useComputersSeen();
  const current = useApiQuery<Current>(
    asks ? `thread-computer:${threadId}:${place ?? ""}:${seen}` : null,
    async () =>
      (await thisPage().call("machines.current", { threadId })) as Current,
    { keepAcrossKeys: true },
  );
  const computer = threadComputerOf({
    reads,
    tracked,
    current: asks && current.error === null ? current.data?.machine : undefined,
    lost: asks && current.error === null ? (current.data?.lost ?? null) : null,
    me: people.me?.id ?? null,
    members: people.members,
  });
  const directory = asks
    ? (current.data?.cwd ?? current.data?.home ?? null)
    : null;
  /** Asked, and nothing answered yet (nor kept from the thread before). */
  const unanswered =
    asks && current.data === undefined && current.error === null;
  return { computer, directory, unanswered };
}

// The card is narrow: four-digit counts beside "Changes" would not fit, so a thousand or
// more is said short (1.3K), and in full in the counts' title.
const CARD_COUNT_FORMAT = new Intl.NumberFormat(undefined, {
  notation: "compact",
  maximumFractionDigits: 1,
});
function formatCardCount(count: number): string {
  return count < 1000
    ? formatDiffCount(count)
    : CARD_COUNT_FORMAT.format(count);
}

type Density = "full" | "compact" | "essential";

/** The machine, the repository and the directory: rows of the card's first section. */
/** Whether the thread's card would be empty for this person (`threadCardIsEmpty`). */
export function useThreadCardIsEmpty(threadId: ThreadId): boolean {
  const thread = useThreadShell(scopeThreadRef(threadId));
  const reads = accessOf(usePeople(), threadId) === "read";
  return threadCardIsEmpty({ reads, worktreePath: thread?.worktreePath });
}

export function ThreadPlaceRows(props: {
  threadId: ThreadId;
  density: Density;
}) {
  const thread = useThreadShell(scopeThreadRef(props.threadId));
  const place = parseAgentsPlace(thread?.worktreePath);
  const repository = thread?.agentsRepository ?? null;
  const folded = props.density === "essential";
  const { computer, directory } = useThreadComputer(
    props.threadId,
    place?.machine ?? null,
    thread?.worktreePath ?? null,
  );

  if (computer === null) return null;
  const computers = folded ? null : openComputers();
  if (computer === "none") {
    return (
      <div
        className={cn(
          "flex text-muted-foreground",
          THREAD_DETAILS_PANEL_LOCKED_ROW_CLASS,
          computers === null
            ? "items-center"
            : "h-auto items-start py-2 sm:h-auto [&>svg]:mt-px",
        )}
        data-thread-detail="no-machine"
      >
        <ServerIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className={THREAD_DETAILS_PANEL_LABEL_CLASS}>
            No machine yet
          </span>
          {computers === null ? null : (
            <ComputersLink open={computers}>Connect a computer</ComputersLink>
          )}
        </span>
      </div>
    );
  }
  // A thread that tracked no folder works in the computer's home, or where it moved to.
  const path = place === null ? directory : (place.path ?? directory);
  return (
    <>
      <Fact
        name="machine"
        label="Machine"
        value={computer.name}
        detail={folded ? null : computer.detail}
        // Its creator is told whose it is: where it is looked after is one press away.
        after={
          computers === null || computer.detail === null ? null : (
            <ComputersLink open={computers}>Computers</ComputersLink>
          )
        }
        icon={
          <ServerIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden />
        }
      />
      {repository !== null && !folded ? (
        <Fact
          name="repository"
          label="Repository"
          value={repository}
          icon={
            <RepositoryTile name={repository} className="size-4 shrink-0" />
          }
        />
      ) : null}
      {/* The directory, unless it is the repository's own folder, which the row above names. */}
      {!folded &&
      (place !== null || path !== null) &&
      !(
        repository !== null &&
        path?.split("/").filter(Boolean).at(-1) === repository
      ) ? (
        <Fact
          name="directory"
          label="Directory"
          value={path ?? "~"}
          icon={
            <FolderIcon
              className={THREAD_DETAILS_PANEL_ICON_CLASS}
              aria-hidden
            />
          }
        />
      ) : null}
    </>
  );
}

/**
 * agents: the line under a thread's message box, as BB's: the computer it works on and the
 * folder it works in, quiet, from what its card says (ThreadPlaceRows). Nothing for a thread
 * whose computer is not known to this person.
 */
export function ThreadPlaceChin(props: { threadId: ThreadId }) {
  const thread = useThreadShell(scopeThreadRef(props.threadId));
  const place = parseAgentsPlace(thread?.worktreePath);
  const { computer, directory, unanswered } = useThreadComputer(
    props.threadId,
    place?.machine ?? null,
    thread?.worktreePath ?? null,
  );
  // agents: while the thread's computer is asked for, its line is kept, empty: a view made anew
  // (a thread opened from a new thread) drew the composer a line lower once it was answered.
  if (computer === null && unanswered)
    return (
      <div aria-hidden className="pointer-events-none">
        <ComposerSurface.ContextStrip
          data-thread-place-chin=""
          className="gap-3 pt-1.5 text-xs font-medium"
        >
          <span className="h-7" />
        </ComposerSurface.ContextStrip>
      </div>
    );
  if (computer === null || computer === "none") return null;
  const path = place === null ? directory : (place.path ?? directory);
  const folder =
    thread?.agentsRepository ?? path?.split("/").filter(Boolean).at(-1) ?? null;
  return (
    <div className="pointer-events-auto">
      <ComposerSurface.ContextStrip
        data-thread-place-chin
        className="gap-3 pt-1.5 text-xs font-medium text-foreground"
      >
        <span
          className="flex h-7 min-w-0 items-center gap-1.5 px-1"
          data-thread-place-chin-machine={computer.name}
        >
          <ServerIcon
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <span className="truncate">On {computer.name}</span>
        </span>
        {folder === null ? null : (
          <span
            className="flex h-7 min-w-0 items-center gap-1.5 px-1"
            title={path ?? folder}
            data-thread-place-chin-folder={folder}
          >
            <FolderIcon
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden
            />
            <span className="truncate">{folder}</span>
          </span>
        )}
      </ComposerSurface.ContextStrip>
    </div>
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
  // The repository's status is its creator's to ask; whoever reads the thread is refused it, and
  // it is not asked before whose the thread is is known.
  const asks = asksAsCreator(accessOf(usePeople(), props.threadId));
  const status = useEnvironmentQuery(
    thread?.worktreePath && asks
      ? repositoryStatusAtom(thread.worktreePath)
      : null,
  ).data;
  const branch = thread?.branch ?? null;
  const pullRequests = thread?.pullRequests ?? [];
  // As the diff tab counts them: everything the thread changed against its base.
  const changes = status?.repository === true ? status : null;
  // Its computer is no longer the thread's to use: said in the backend's words, beside what was
  // last seen of it.
  const unavailable = status?.unavailable ?? null;
  const folded = props.density === "essential";

  if (thread?.worktreePath == null) return null;
  if (
    branch === null &&
    pullRequests.length === 0 &&
    changes === null &&
    unavailable === null
  ) {
    return null;
  }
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
            icon={
              <GitBranchIcon
                className={THREAD_DETAILS_PANEL_ICON_CLASS}
                aria-hidden
              />
            }
          />
        ) : null}
        {pullRequests.length > 0 && !folded ? (
          <div
            className="px-1.5 py-1 text-xs"
            data-thread-detail="pull-requests"
          >
            <ThreadPullRequestsMiniList
              pullRequests={pullRequests}
              onOpenPullRequest={(event, url) =>
                openPrLink(event, url, threadRef)
              }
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
            <FileDiffIcon
              className={THREAD_DETAILS_PANEL_ICON_CLASS}
              aria-hidden
            />
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-left",
                THREAD_DETAILS_PANEL_LABEL_CLASS,
              )}
            >
              Changes
            </span>
            <span
              className="flex shrink-0 items-center gap-1 font-mono text-xs tabular-nums"
              title={`+${formatDiffCount(changes.added)} -${formatDiffCount(changes.removed)}`}
            >
              <span className="text-success">
                +{formatCardCount(changes.added)}
              </span>
              <span className="text-destructive">
                -{formatCardCount(changes.removed)}
              </span>
            </span>
          </ThreadDetailsControl>
        ) : null}
        {unavailable !== null ? (
          <p
            className="px-1.5 py-1 text-xs leading-snug text-muted-foreground"
            data-thread-detail="unavailable"
          >
            {unavailable}
          </p>
        ) : null}
      </div>
    </ThreadDetailsSection>
  );
}
