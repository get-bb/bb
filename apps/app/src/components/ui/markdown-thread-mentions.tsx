import { createContext, useContext, type ReactNode } from "react";
import type { PromptMentionResource, PromptTextMention } from "@bb/domain";
import { isProjectId } from "@bb/markdown";
import {
  MessageMentionPill,
  PromptMentionPill,
  resolveThreadMentionResource,
} from "@/components/thread/timeline/ConversationMessageMentions.js";
import {
  unresolvedProjectMentionResource,
  useProjectMentionResource,
  useRawThreadMentionResource,
  useSidebarThreadMentionResource,
  useThreadMentionResource,
} from "@/components/thread/ThreadTitleMentions.js";

interface ThreadMentionElementProps {
  children?: ReactNode;
  "data-message-seq"?: string;
  "data-raw-thread-id"?: string;
  "data-raw-thread-inline-code"?: string;
  "data-thread-id"?: string;
}

interface ProjectMentionElementProps {
  children?: ReactNode;
  "data-project-id"?: string;
  "data-raw-project-id"?: string;
  "data-raw-project-inline-code"?: string;
}

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "bb-thread-mention": ThreadMentionElementProps;
      "bb-project-mention": ProjectMentionElementProps;
    }
  }
}

export const EMPTY_THREAD_MENTIONS: readonly PromptTextMention[] = [];

export const ThreadMentionsContext = createContext<
  readonly PromptTextMention[]
>(EMPTY_THREAD_MENTIONS);

function UnresolvedMentionText({
  inlineCode,
  source,
}: {
  inlineCode: boolean;
  source: ReactNode;
}) {
  return inlineCode ? (
    <code className="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-xs">
      {source}
    </code>
  ) : (
    source
  );
}

function RawThreadMentionPillWithQuery({
  inlineCode,
  messageSeq,
  source,
  threadId,
}: {
  inlineCode: boolean;
  messageSeq: number | null;
  source: string;
  threadId: string;
}) {
  const resource = useRawThreadMentionResource(threadId);
  if (resource === null) {
    return <UnresolvedMentionText inlineCode={inlineCode} source={source} />;
  }
  if (messageSeq !== null) {
    return (
      <MessageMentionPill
        messageSeq={messageSeq}
        resource={resource}
        threadId={threadId}
      />
    );
  }
  return <PromptMentionPill resource={resource} serializedText={source} />;
}

function ResolvedThreadMentionPill({
  messageSeq,
  resource,
  threadId,
}: {
  messageSeq: number | null;
  resource: PromptMentionResource;
  threadId: string;
}) {
  if (messageSeq !== null) {
    return (
      <MessageMentionPill
        messageSeq={messageSeq}
        resource={resource}
        threadId={threadId}
      />
    );
  }
  return (
    <PromptMentionPill
      resource={resource}
      serializedText={`@thread:${threadId}`}
    />
  );
}

function ThreadMentionPillWithQuery({
  messageSeq,
  threadId,
}: {
  messageSeq: number | null;
  threadId: string;
}) {
  const mentions = useContext(ThreadMentionsContext);
  const liveResource = useThreadMentionResource(threadId);
  const resource =
    liveResource ?? resolveThreadMentionResource(mentions, threadId);
  return (
    <ResolvedThreadMentionPill
      messageSeq={messageSeq}
      resource={resource}
      threadId={threadId}
    />
  );
}

export function ThreadMentionElement(props: ThreadMentionElementProps) {
  const mentions = useContext(ThreadMentionsContext);
  const threadId = props["data-thread-id"] ?? "";
  const rawThreadId = props["data-raw-thread-id"];
  const rawMessageSeq = props["data-message-seq"];
  const messageSeq = rawMessageSeq === undefined ? null : Number(rawMessageSeq);
  const sidebarResource = useSidebarThreadMentionResource(threadId);
  if (threadId.length === 0) {
    return null;
  }
  if (rawThreadId !== undefined) {
    return (
      <RawThreadMentionPillWithQuery
        inlineCode={props["data-raw-thread-inline-code"] !== undefined}
        messageSeq={messageSeq}
        source={typeof props.children === "string" ? props.children : threadId}
        threadId={threadId}
      />
    );
  }
  const persistedResource = mentions.find(
    (mention) =>
      mention.resource.kind === "thread" &&
      mention.resource.threadId === threadId,
  )?.resource;
  const resource = sidebarResource ?? persistedResource;
  if (resource === undefined) {
    return (
      <ThreadMentionPillWithQuery messageSeq={messageSeq} threadId={threadId} />
    );
  }
  return (
    <ResolvedThreadMentionPill
      messageSeq={messageSeq}
      resource={resource}
      threadId={threadId}
    />
  );
}

export function ProjectMentionElement(props: ProjectMentionElementProps) {
  const projectId = props["data-project-id"] ?? "";
  const resource = useProjectMentionResource(projectId);
  if (!isProjectId(projectId)) {
    return props.children;
  }
  if (resource === null && props["data-raw-project-id"] !== undefined) {
    return (
      <UnresolvedMentionText
        inlineCode={props["data-raw-project-inline-code"] !== undefined}
        source={props.children}
      />
    );
  }
  return (
    <PromptMentionPill
      resource={resource ?? unresolvedProjectMentionResource(projectId)}
      serializedText={`@project:${projectId}`}
    />
  );
}
