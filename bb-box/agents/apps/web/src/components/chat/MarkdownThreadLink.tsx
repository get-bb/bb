import { scopeThreadRef } from "~/model/environment";
import type { ThreadId } from "@bb-box/agents-shared/types";
import {
  formatThreadLink,
  percentDecodedThreadLinkId,
  resolveThreadLinkRef,
} from "@bb-box/agents-shared/threadLinks";
import { Link } from "@tanstack/react-router";
import { MessageSquareTextIcon } from "~/lib/icons";

import {
  useProject,
  useThreadRefs,
  useThreadShell,
} from "../../state/entities";
import { ProjectFavicon } from "../ProjectFavicon";

export function MarkdownThreadLink(props: {
  readonly threadId: ThreadId;
  readonly label: string;
}) {
  const decodedId = percentDecodedThreadLinkId(props.threadId);
  const written = useThreadShell(scopeThreadRef(props.threadId));
  const decoded = useThreadShell(
    written === null && decodedId !== null ? scopeThreadRef(decodedId) : null,
  );
  const local = written ?? decoded;
  const refs = useThreadRefs(local === null);
  const remote = useThreadShell(
    local === null
      ? resolveThreadLinkRef(scopeThreadRef(props.threadId), refs)
      : null,
  );
  const thread = local ?? remote;
  const threadId = thread?.id ?? props.threadId;
  const workspaceProject = useProject();
  const project = thread ? workspaceProject : null;
  const title = thread?.title.trim() || props.label;
  return (
    <Link
      to="/$threadId"
      params={{ threadId }}
      title={thread === null ? "Thread no longer available" : project?.title}
      data-markdown-copy={formatThreadLink(threadId, title)}
    >
      <span
        className="ms-[0.25em] me-[0.2em] inline-flex size-[14px] [vertical-align:-0.125em]"
        aria-hidden
      >
        {project === null ? (
          <MessageSquareTextIcon className="block size-full shrink-0" />
        ) : (
          <ProjectFavicon project={project} className="size-full" />
        )}
      </span>
      {title}
    </Link>
  );
}
