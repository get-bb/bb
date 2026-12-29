import { Navigate, threadDisplayTitle } from "@get-bb/plugin";
import type { Client, ThreadsView } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import {
  THREAD_INFO_SECTION_GROUPS,
  InfoList,
  InfoSection,
  resolveThreadStatus,
  ThreadContextCardRow,
  ThreadStatusGlyph,
  ThreadTitleText,
  useSidebarThreads,
  useSidebarThreadDraft,
  useSidebarThreadRowStatus,
  type ThreadContextCardProps,
  type SidebarThread,
} from "@get-bb/plugin/ui";
import { Icon } from "@bb/shared-ui/icon";
import { InfoRowTime } from "@bb/shared-ui/info-list-row";

function ChildThreadGlyph({ thread }: { thread: SidebarThread }) {
  const { hasUnsubmittedDraft } = useSidebarThreadDraft(thread.id);
  const rowStatus = useSidebarThreadRowStatus(thread.id);
  const status = resolveThreadStatus({
    thread,
    hiddenThreads: [],
    hasUnsubmittedDraft,
    rowStatus,
  });
  if (status.indicator === "none" && status.rowStatus === null) {
    return <Icon name="ChildThread" aria-hidden />;
  }
  return (
    <ThreadStatusGlyph
      indicator={status.indicator}
      rowStatus={status.rowStatus}
      size="compact"
    />
  );
}

function ChildThreadRow({ thread }: { thread: SidebarThread }) {
  const navigate = useService(Navigate);
  const title = threadDisplayTitle(thread);
  return (
    <li className="list-none">
      <ThreadContextCardRow
        leading={<ChildThreadGlyph thread={thread} />}
        label={<ThreadTitleText title={title} />}
        title={title}
        trailing={<InfoRowTime timestamp={thread.updatedAt} />}
        onClick={() => navigate.toThread(thread.id)}
      />
    </li>
  );
}

function ChildThreadsSection({ threadId }: ThreadContextCardProps) {
  const { threads } = useSidebarThreads({
    projectFilter: {
      projectId: undefined,
      parentThreadId: threadId,
    },
  });
  const children = threads.filter(
    (thread) =>
      thread.parentThreadId === threadId &&
      !thread.isHidden &&
      thread.originKind === null,
  );
  if (children.length === 0) return null;
  return (
    <InfoSection label="Child threads" count={children.length}>
      <InfoList
        items={children}
        getKey={(child) => child.id}
        limit={4}
        renderItem={(child) => <ChildThreadRow thread={child} />}
      />
    </InfoSection>
  );
}

export function addChildThreads(
  threadsView: Client<typeof ThreadsView, "app">,
): void {
  threadsView.contextItem.add({
    id: "childThreads",
    title: "Child threads",
    group: THREAD_INFO_SECTION_GROUPS.related,
    order: 10,
    card: { section: ChildThreadsSection },
  });
}
