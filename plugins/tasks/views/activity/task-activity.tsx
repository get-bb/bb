import { useMemo, useRef, useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowUp02Icon from "@hugeicons/core-free-icons/ArrowUp02Icon";
import AttachmentIcon from "@hugeicons/core-free-icons/AttachmentIcon";
import File01Icon from "@hugeicons/core-free-icons/File01Icon";
import Notification02Icon from "@hugeicons/core-free-icons/Notification02Icon";
import NotificationOff02Icon from "@hugeicons/core-free-icons/NotificationOff02Icon";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { TasksEditor } from "../../editor/tasks-editor.js";
import { Navigate } from "@get-bb/plugin";
import { useService } from "@get-bb/plugin/app";
import { saveFile } from "@get-bb/plugin/experimental-ui";
import {
  useMentionItems,
  useTasksQuery,
  useTasksUi,
} from "../../shell/data.js";
import { Lightbox } from "../detail/attachments.js";
import {
  AttachmentChip,
  settleStagedUploads,
  stageFiles,
  uploadStagedAttachments,
  useStagedAttachmentRetry,
  type StagedAttachment,
} from "../../components/staged-attachments.js";
import { attachmentDownloadUrl } from "../../shared/attachments.js";
import type {
  Attachment,
  Comment,
  DisplayComment,
} from "../../shared/contract.js";
import { errorMessage } from "../../shared/errors.js";
import {
  formatFileSize,
  formatRelativeTime,
  splitSystemBody,
  useNowTick,
} from "./time.js";
import { CommentAuthor } from "./comment-author.js";
import { CommentProviderAvatar } from "./provider-logo.js";

interface FeedEntry {
  comment: DisplayComment;
  attachments: Attachment[];
}

export function activityFeedEntries(
  comments: readonly DisplayComment[],
  attachments: readonly Attachment[],
): FeedEntry[] {
  const attachmentsByCommentId = new Map<string, Attachment[]>();
  for (const attachment of attachments) {
    if (attachment.commentId === null) continue;
    const entries = attachmentsByCommentId.get(attachment.commentId);
    if (entries === undefined) {
      attachmentsByCommentId.set(attachment.commentId, [attachment]);
    } else {
      entries.push(attachment);
    }
  }
  return comments.map((comment) => ({
    comment,
    attachments: attachmentsByCommentId.get(comment.id) ?? [],
  }));
}

const selectComments = (result: { comments: DisplayComment[] }) =>
  result.comments;
const selectAttachments = (result: { attachments: Attachment[] }) =>
  result.attachments;

function useActivityFeed(taskId: string) {
  const comments = useTasksQuery(
    (api) => api.listComments({ taskId }),
    selectComments,
  );
  const attachments = useTasksQuery(
    (api) => api.listAttachments({ commentsOfTaskId: taskId }),
    selectAttachments,
  );
  const data = useMemo(
    () =>
      comments.data === undefined || attachments.data === undefined
        ? undefined
        : activityFeedEntries(comments.data, attachments.data),
    [comments.data, attachments.data],
  );
  return {
    data,
    error: comments.error ?? attachments.error,
    isLoading: comments.isLoading || attachments.isLoading,
  };
}

type AgentNotificationTarget =
  | { kind: "ready"; title: string }
  | { kind: "none" }
  | { kind: "unavailable" };

export function agentNotificationTarget(
  comments: readonly DisplayComment[],
): AgentNotificationTarget {
  let latest: DisplayComment | undefined;
  for (let index = comments.length - 1; index >= 0; index -= 1) {
    const comment = comments[index];
    if (comment?.kind === "agent") {
      latest = comment;
      break;
    }
  }
  if (!latest) return { kind: "none" };
  if (latest.threadId === null || latest.threadTitle === null) {
    return { kind: "unavailable" };
  }
  return { kind: "ready", title: latest.threadTitle };
}

function UserAvatar({ name }: { name: string }) {
  const initial = (name.trim()[0] ?? "S").toUpperCase();
  return (
    <span
      aria-hidden
      className="z-[1] mt-px flex size-[22px] shrink-0 items-center justify-center rounded-full bg-attention text-2xs font-bold text-background outline outline-2 outline-background"
    >
      {initial}
    </span>
  );
}

function FileAttachmentCard({ attachment }: { attachment: Attachment }) {
  return (
    <a
      href={attachmentDownloadUrl(attachment.id)}
      download={attachment.fileName}
      onClick={(event) => {
        event.preventDefault();
        void saveFile({
          url: attachmentDownloadUrl(attachment.id),
          fileName: attachment.fileName,
        });
      }}
      title={`${attachment.fileName} · ${formatFileSize(attachment.sizeBytes)}`}
      className="inline-flex min-w-0 max-w-60 items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs shadow-2xs hover:border-input hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <span className="flex size-6 shrink-0 items-center justify-center rounded-sm bg-secondary text-muted-foreground">
        <HugeiconsIcon icon={File01Icon} className="size-3.5" />
      </span>
      <span className="min-w-0">
        <span className="block truncate">{attachment.fileName}</span>
        <small className="block text-2xs text-muted-foreground">
          {formatFileSize(attachment.sizeBytes)}
        </small>
      </span>
    </a>
  );
}

function ImageAttachmentFigure({
  attachment,
  onOpenImage,
}: {
  attachment: Attachment;
  onOpenImage: (attachment: Attachment) => void;
}) {
  return (
    <figure className="relative m-0 flex min-w-0 max-w-full flex-col">
      <button
        type="button"
        aria-label={`View ${attachment.fileName}`}
        title={attachment.fileName}
        className="block max-w-[211px] rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring @2xl:max-w-[282px]"
        onClick={() => onOpenImage(attachment)}
      >
        <img
          src={attachmentDownloadUrl(attachment.id)}
          alt={attachment.fileName}
          className="h-24 w-auto min-w-15 max-w-full cursor-zoom-in rounded-md border border-border bg-muted object-cover hover:border-input @2xl:h-32 @2xl:min-w-20"
        />
      </button>
      <figcaption
        title={attachment.fileName}
        className="mt-0.5 w-0 min-w-full truncate px-1 text-center text-2xs text-muted-foreground"
      >
        {attachment.fileName}
      </figcaption>
    </figure>
  );
}

export function AttachmentTracks({
  attachments,
  onOpenImage,
}: {
  attachments: Attachment[];
  onOpenImage: (attachment: Attachment) => void;
}) {
  const files = attachments.filter((attachment) => !attachment.isImage);
  const images = attachments.filter((attachment) => attachment.isImage);
  return (
    <div className="mt-1.5">
      {files.length > 0 ? (
        <div className="flex flex-wrap items-start gap-1.5">
          {files.map((attachment) => (
            <FileAttachmentCard key={attachment.id} attachment={attachment} />
          ))}
        </div>
      ) : null}
      {images.length > 0 ? (
        <div
          className={cn(
            "flex flex-wrap items-start gap-x-2.5 gap-y-2",
            files.length > 0 && "mt-2",
          )}
        >
          {images.map((attachment) => (
            <ImageAttachmentFigure
              key={attachment.id}
              attachment={attachment}
              onOpenImage={onOpenImage}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function SystemEvent({ comment, nowMs }: { comment: Comment; nowMs: number }) {
  return (
    <div className="relative z-[1] my-2 flex items-center gap-2 text-xs text-muted-foreground">
      <span
        aria-hidden
        className="mx-[7px] size-2 shrink-0 rounded-full border-2 border-muted bg-card"
      />
      <span className="min-w-0 truncate">
        {splitSystemBody(comment.body, comment.authorName).map(
          (segment, index) =>
            segment.bold ? (
              <span key={index} className="font-medium text-foreground/80">
                {segment.text}
              </span>
            ) : (
              <span key={index}>{segment.text}</span>
            ),
        )}
        <span className="text-muted-foreground/70">
          {" · "}
          {formatRelativeTime(comment.createdAt, nowMs)}
        </span>
      </span>
    </div>
  );
}

function CommentCard({ entry, nowMs }: { entry: FeedEntry; nowMs: number }) {
  const { comment, attachments } = entry;
  const agent = comment.kind === "agent";
  const navigate = useService(Navigate);
  const [lightbox, setLightbox] = useState<Attachment | null>(null);
  return (
    <div className="relative mb-3.5 flex gap-2.5">
      {agent ? (
        <CommentProviderAvatar provider={comment.provider} />
      ) : (
        <UserAvatar name={comment.authorName} />
      )}
      <div className="min-w-0 flex-1">
        <div className="mb-0.5 flex items-baseline gap-1.5 text-xs">
          <CommentAuthor comment={comment} onOpenThread={navigate.toThread} />
          {agent && comment.presetName ? (
            <span className="rounded-sm bg-secondary px-1 py-px text-2xs font-semibold text-muted-foreground">
              {comment.presetName}
            </span>
          ) : null}
          <time className="text-2xs text-muted-foreground">
            {formatRelativeTime(comment.createdAt, nowMs)}
          </time>
        </div>
        <TasksEditor
          value={comment.body}
          onChange={() => {}}
          readOnly
          variant="comment"
          onOpenThread={(threadId) => navigate.toThread(threadId)}
        />
        {attachments.length > 0 ? (
          <AttachmentTracks
            attachments={attachments}
            onOpenImage={setLightbox}
          />
        ) : null}
        {lightbox ? (
          <Lightbox attachment={lightbox} onClose={() => setLightbox(null)} />
        ) : null}
        {comment.kind === "user" && comment.notifiedCount > 0 ? (
          <div className="mt-1 flex items-center gap-1 text-2xs font-medium text-success">
            <HugeiconsIcon icon={Notification02Icon} className="size-2.5" />
            notified the last responding agent
          </div>
        ) : null}
      </div>
    </div>
  );
}

interface ComposerProps {
  taskId: string;
  notificationTarget: AgentNotificationTarget;
}

export function CommentComposer({ taskId, notificationTarget }: ComposerProps) {
  const api = useTasksUi();
  const navigate = useService(Navigate);
  const mentionItems = useMentionItems();
  const [body, setBody] = useState("");
  const [notify, setNotify] = useState(true);
  const [pendingFiles, setPendingFiles] = useState<StagedAttachment[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const sendingRef = useRef(false);

  const staged = pendingFiles.filter((entry) => entry.status === "staged");
  const canSend = !sending && (body.trim().length > 0 || staged.length > 0);

  const stageMore = (files: File[]) => {
    if (files.length === 0) return;
    const additions = stageFiles(files);
    setPendingFiles((current) => [...current, ...additions]);
  };

  const removeFile = (id: number) =>
    setPendingFiles((files) => files.filter((entry) => entry.id !== id));

  const retryUpload = useStagedAttachmentRetry(setPendingFiles, () =>
    setError(null),
  );

  const send = async () => {
    if (!canSend || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    const text = body.trim();
    try {
      const comment: Comment = (
        await api.createComment({
          taskId,
          body: text,
          notify: notify && notificationTarget.kind === "ready",
          allowEmptyBody: text.length === 0,
        })
      ).comment;
      setBody("");
      const failed = await uploadStagedAttachments(staged, {
        commentId: comment.id,
      });
      setPendingFiles((files) => settleStagedUploads(files, staged, failed));
      if (failed.length > 0) {
        setError(
          `The comment posted, but ${failed.length} attachment${failed.length > 1 ? "s" : ""} failed to upload — retry below.`,
        );
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    <div className="mt-3.5 rounded-lg border border-border bg-card px-3.5 pb-2.5 pt-3 shadow-2xs transition-colors focus-within:border-input focus-within:ring-1 focus-within:ring-ring">
      <TasksEditor
        value={body}
        onChange={setBody}
        variant="comment"
        placeholder="Leave a comment… @-mention tasks and threads to link them"
        className="min-h-11"
        mentionItems={mentionItems}
        onOpenThread={(threadId) => navigate.toThread(threadId)}
        onAttachFiles={stageMore}
        onSubmit={() => void send()}
      />
      {pendingFiles.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {pendingFiles.map((entry) => (
            <AttachmentChip
              key={entry.id}
              entry={entry}
              onRemove={() => removeFile(entry.id)}
              onRetry={
                entry.status === "failed"
                  ? () => void retryUpload(entry)
                  : undefined
              }
            />
          ))}
        </div>
      ) : null}
      {error ? (
        <div className="mt-2 text-xs text-destructive">{error}</div>
      ) : null}
      <div className="mt-2 flex items-center gap-1.5">
        <AgentNotificationControl
          target={notificationTarget}
          checked={notify}
          onCheckedChange={setNotify}
        />
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(event) => {
            stageMore([...(event.target.files ?? [])]);
            event.target.value = "";
          }}
        />
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label="Attach file"
          className="size-6.5 shrink-0 text-muted-foreground"
          onClick={() => fileInputRef.current?.click()}
        >
          <HugeiconsIcon icon={AttachmentIcon} className="size-3.5" />
        </Button>
        <Button
          type="button"
          size="icon"
          aria-label="Comment"
          disabled={!canSend}
          className="size-6.5 shrink-0 rounded-md bg-foreground text-background hover:bg-foreground/90"
          onClick={() => void send()}
        >
          <HugeiconsIcon icon={ArrowUp02Icon} className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

export function AgentNotificationControl({
  target,
  checked,
  onCheckedChange,
}: {
  target: AgentNotificationTarget;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const enabled = target.kind === "ready";
  const on = enabled && checked;
  const label =
    target.kind === "ready"
      ? `Notify ${target.title}`
      : target.kind === "none"
        ? "No prior agent reply to notify"
        : "Latest responding agent can’t be notified";
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            role="switch"
            aria-checked={on}
            aria-disabled={!enabled}
            aria-label={label}
            onClick={() => {
              if (enabled) onCheckedChange(!checked);
            }}
            className={cn(
              "mr-auto size-6.5 shrink-0",
              on ? "text-foreground" : "text-muted-foreground",
              !enabled &&
                "cursor-not-allowed opacity-60 hover:bg-transparent hover:text-muted-foreground",
            )}
          >
            <HugeiconsIcon
              icon={on ? Notification02Icon : NotificationOff02Icon}
              className="size-3.5"
            />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

interface TaskActivityProps {
  taskId: string;
}

export function TaskActivity({ taskId }: TaskActivityProps) {
  const feed = useActivityFeed(taskId);
  const nowMs = useNowTick();
  const entries = useMemo(() => feed.data ?? [], [feed.data]);
  const notificationTarget = useMemo(
    () => agentNotificationTarget(entries.map((entry) => entry.comment)),
    [entries],
  );

  return (
    <section aria-label="Activity">
      <div className="mt-6 border-t border-border-hairline" />
      <h2 className="pb-3 pt-4 text-sm font-semibold">Activity</h2>
      <div
        className={cn(
          "relative",
          entries.length > 0 &&
            "before:absolute before:bottom-1.5 before:left-[11px] before:top-1.5 before:w-px before:bg-border-hairline",
        )}
      >
        {feed.error ? (
          <div className="text-xs text-destructive">{feed.error}</div>
        ) : null}
        {entries.length === 0 && !feed.isLoading && !feed.error ? (
          <div className="text-xs text-muted-foreground">No activity yet.</div>
        ) : null}
        {entries.map((entry) =>
          entry.comment.kind === "system" ? (
            <SystemEvent
              key={entry.comment.id}
              comment={entry.comment}
              nowMs={nowMs}
            />
          ) : (
            <CommentCard key={entry.comment.id} entry={entry} nowMs={nowMs} />
          ),
        )}
      </div>
      <CommentComposer
        taskId={taskId}
        notificationTarget={notificationTarget}
      />
    </section>
  );
}
