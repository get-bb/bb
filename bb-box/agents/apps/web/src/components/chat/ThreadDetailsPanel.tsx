import {
  ThreadPlaceRows,
  ThreadSourceControl,
  useThreadCardIsEmpty,
} from "../agents/ThreadPlaceDetails"; // agents
import type { ThreadId } from "@bb-box/agents-shared/types";

import type { DraftId } from "../../composerDraftStore";
import { type ComponentProps } from "react";
import { ThreadDetailsCard } from "./ThreadDetailsCard";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { ThreadRelationshipsPanel } from "./ThreadRelationshipsControl";

export interface ThreadDetailsPanelProps extends Pick<
  ComponentProps<typeof ThreadDetailsCard>,
  "onPresentationChange"
> {
  threadId: ThreadId;
  draftId?: DraftId;
  onOpenChanges?: () => void;
}

export function ThreadDetailsPanel(props: ThreadDetailsPanelProps) {
  // agents: a draft's card held only the controls switched off below, so it is not drawn.
  // A thread's says where it works and what it changed (ThreadPlaceDetails), and the threads
  // it is related to.
  // Nor one with nothing in it for this person (a reader's, of a thread with no worktree).
  const empty = useThreadCardIsEmpty(props.threadId);
  if (props.draftId || empty) {
    return null;
  }

  return (
    <ThreadDetailsCard
      threadRef={{ threadId: props.threadId }}
      onPresentationChange={props.onPresentationChange}
    >
      {(density) => (
        <>
          <ThreadDetailsSection
            headingId="thread-details-workspace-heading"
            title="Workspace"
            separated={false}
            showHeading={false}
          >
            <div className="flex flex-col">
              {/* agents: no run context (environment, project, worktree mode), editor or
                  project scripts to show; see agents.ts. Where the thread works instead. */}
              {!props.draftId ? (
                <ThreadPlaceRows threadId={props.threadId} density={density} />
              ) : null}
            </div>
          </ThreadDetailsSection>

          {/* agents: no local git card. */}

          {/* agents: the branch, the pull requests and what changed, in the git card's place. */}
          {!props.draftId ? (
            <ThreadSourceControl
              threadId={props.threadId}
              density={density}
              onOpenChanges={props.onOpenChanges}
            />
          ) : null}

          {density === "full" && !props.draftId ? (
            <ThreadRelationshipsPanel threadId={props.threadId} />
          ) : null}
        </>
      )}
    </ThreadDetailsCard>
  );
}
