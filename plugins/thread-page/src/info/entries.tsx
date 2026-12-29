import { useCallback, useState } from "react";
import { Threads } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import {
  DetailRow,
  InfoList,
  InfoSection,
  resolveThreadStatus,
  showErrorToast,
  ThreadStatusGlyph,
  ThreadTitleText as ThreadTitle,
  useSidebarThreads,
  useSidebarThreadDraft,
  useSidebarThreadRowStatus,
  UrlLink,
  type ThreadInfoProps,
  type SidebarThread,
} from "@get-bb/plugin/ui";
import { useThread } from "../use-thread.js";
import { Icon, type IconName } from "@bb/shared-ui/icon";
import { InfoListRow, InfoRowTime } from "@bb/shared-ui/info-list-row";
import { OptionPicker } from "@bb/shared-ui/option-picker";
import { ThreadUnarchiveButton } from "@bb/shared-ui/thread-unarchive-button";
import DirectoryRow from "./directory-row";
import EnvironmentRow from "./environment-row";
import MachineRow from "./machine-row";
import ParentRow from "./parent-row";
import ThreadStorageSection from "./thread-storage-section";

const PARENT_NOTIFICATIONS_OPTIONS = [
  {
    value: "auto",
    label: "Auto",
    description: "Every finished turn, failure, and blocker",
  },
  {
    value: "stuck",
    label: "When stuck",
    description: "Only failures, interruptions, and blockers",
  },
  { value: "off", label: "Off", description: "Never" },
] as const;

function ParentNotificationsRow({ threadId }: ThreadInfoProps) {
  const thread = useThread(threadId);
  const threads = useService(Threads);
  const [isPending, setIsPending] = useState(false);
  if (thread === null || thread.parentThreadId === null) return null;
  return (
    <DetailRow icon="Megaphone02" label="Notify parent">
      <OptionPicker
        label="Notify parent"
        value={thread.parentNotifications}
        options={PARENT_NOTIFICATIONS_OPTIONS}
        className="-mx-1 h-5 rounded-sm font-normal text-foreground hover:bg-state-hover data-[state=open]:bg-state-hover"
        caretClassName="size-3"
        disabled={isPending}
        showChevronWhenDisabled
        onChange={(parentNotifications) => {
          setIsPending(true);
          threads
            .update(thread.id, { parentNotifications })
            .catch((error: unknown) => {
              showErrorToast({
                error,
                fallbackMessage: "Failed to change parent notifications.",
              });
            })
            .finally(() => setIsPending(false));
        }}
      />
    </DetailRow>
  );
}

function ProjectRow({ projectId }: ThreadInfoProps) {
  const { projects } = useSidebarThreads({
    paginateActive: true,
  });
  const projectName = projects.find(
    (project) => project.id === projectId,
  )?.name;
  if (!projectName) return null;
  return (
    <DetailRow icon="Folder" label="Project">
      <span className="block min-w-0 truncate" title={projectName}>
        {projectName}
      </span>
    </DetailRow>
  );
}

function EnvironmentProvisioningFailureRow({
  threadId,
  environment,
}: ThreadInfoProps) {
  const thread = useThread(threadId);
  if (
    environment !== null ||
    thread === null ||
    thread.runtime.failure !== "provisioning" ||
    thread.environmentId !== null
  ) {
    return null;
  }
  return (
    <DetailRow icon="AlertTriangle" label="Environment">
      <span className="flex min-w-0 items-center gap-1">
        <span className="min-w-0 truncate">Not created</span>
        <span className="shrink-0 text-muted-foreground">
          · provisioning failed
        </span>
      </span>
    </DetailRow>
  );
}

function ArchivedRow({ threadId }: ThreadInfoProps) {
  const thread = useThread(threadId);
  const threads = useService(Threads);
  const [isPending, setIsPending] = useState(false);
  const onUnarchive = useCallback(() => {
    setIsPending(true);
    threads
      .unarchive(threadId)
      .catch((error: unknown) => {
        showErrorToast({
          error,
          fallbackMessage: "Failed to unarchive thread.",
        });
      })
      .finally(() => setIsPending(false));
  }, [threadId, threads]);
  if (thread === null || thread.archivedAt === null) return null;
  return (
    <DetailRow icon="Archive" label="Archived">
      <span className="block truncate">
        <ThreadUnarchiveButton
          isPending={isPending}
          onUnarchive={onUnarchive}
        />
      </span>
    </DetailRow>
  );
}

function RelatedThreadGlyph({
  thread,
  idleIcon,
}: {
  thread: SidebarThread;
  idleIcon: IconName | null;
}) {
  const { hasUnsubmittedDraft } = useSidebarThreadDraft(thread.id);
  const rowStatus = useSidebarThreadRowStatus(thread.id);
  const { indicator } = resolveThreadStatus({
    thread,
    hiddenThreads: [],
    hasUnsubmittedDraft,
    rowStatus,
  });
  if (indicator === "none" && rowStatus === null) {
    return idleIcon === null ? null : (
      <Icon name={idleIcon} aria-hidden="true" />
    );
  }
  return (
    <ThreadStatusGlyph
      indicator={indicator}
      rowStatus={rowStatus}
      size="compact"
    />
  );
}

function rawDisplayTitle(thread: SidebarThread): string {
  if (thread.title && thread.title.trim().length > 0) return thread.title;
  if (thread.titleFallback && thread.titleFallback.trim().length > 0) {
    return thread.titleFallback;
  }
  return `Thread ${thread.id.slice(0, 8)}`;
}

function RelatedThreadsSection({
  label,
  threads,
  idleIcon,
}: {
  label: string;
  threads: readonly SidebarThread[];
  idleIcon: IconName | null;
}) {
  if (threads.length === 0) return null;
  return (
    <InfoSection label={label} count={threads.length}>
      <InfoList
        items={threads}
        getKey={(relatedThread) => relatedThread.id}
        renderItem={(relatedThread) => {
          const title = rawDisplayTitle(relatedThread);
          return (
            <InfoListRow
              leading={
                <span className="flex items-center text-subtle-foreground [&_[data-icon-root]]:size-3">
                  <RelatedThreadGlyph
                    thread={relatedThread}
                    idleIcon={idleIcon}
                  />
                </span>
              }
              name={<ThreadTitle title={title} />}
              title={title}
              target={{
                kind: "custom",
                render: (primary) => (
                  <UrlLink
                    href={relatedThread.href}
                    title={primary.title}
                    className={primary.className}
                  >
                    {primary.children}
                  </UrlLink>
                ),
              }}
              trailing={<InfoRowTime timestamp={relatedThread.updatedAt} />}
            />
          );
        }}
      />
    </InfoSection>
  );
}

function ChildThreadsSection({ threadId }: ThreadInfoProps) {
  const { threads } = useSidebarThreads({
    projectFilter: {
      projectId: undefined,
      parentThreadId: threadId,
    },
  });
  const children = threads.filter(
    (thread) => thread.originKind === null && !thread.isHidden,
  );
  return (
    <RelatedThreadsSection
      label="Child threads"
      threads={children}
      idleIcon="ChildThread"
    />
  );
}

function ForksSection({ projectId, threadId }: ThreadInfoProps) {
  const { threads } = useSidebarThreads({
    projectFilter: { projectId, sourceThreadId: threadId },
  });
  const forks = threads.filter(
    (thread) => thread.originKind === "fork" && !thread.isHidden,
  );
  return (
    <RelatedThreadsSection label="Forks" threads={forks} idleIcon={null} />
  );
}

export default {
  ArchivedRow,
  ChildThreadsSection,
  DirectoryRow,
  EnvironmentProvisioningFailureRow,
  EnvironmentRow,
  MachineRow,
  ForksSection,
  ParentNotificationsRow,
  ParentRow,
  ProjectRow,
  ThreadStorageSection,
};
