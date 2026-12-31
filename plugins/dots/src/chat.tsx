import { useState } from "react";
import { Ui, Workspace } from "@get-bb/plugin";
import type { AgentMessageProps, AgentMessageSummary } from "@get-bb/plugin/ui";
import { useObserve, useService } from "@get-bb/plugin/app";
import { Dots, type CallSummary, type Attachments } from "../contract";
import { OptionPicker, PostCard } from "./cards";
import { articleTab } from "./article-panel";
import { Glyph } from "./phone";
import "./chat.css";

export function CallBubble({ detail }: { detail: CallSummary }) {
  return (
    <div className="dots-call-history">
      {detail.calls.map(({ label, duration }, i) => (
        <div key={i} className="dots-call-outcome">
          <Glyph />
          <span>
            {label}
            {duration !== null && (
              <span className="dots-call-duration"> · {duration}</span>
            )}
          </span>
        </div>
      ))}
      {detail.pending && <span role="status">Summarizing…</span>}
      {detail.summary && <div>{detail.summary}</div>}
    </div>
  );
}

function FileLink({
  src,
  file,
}: {
  src: string;
  file: Attachments["files"][number];
}) {
  const [failed, setFailed] = useState(false);
  if (file.preview && !failed)
    return (
      <a href={src} target="_blank" rel="noreferrer">
        <img
          loading="lazy"
          alt={file.name}
          src={src}
          onError={() => setFailed(true)}
        />
      </a>
    );
  return (
    <a href={src} download={file.name}>
      Download {file.name}
    </a>
  );
}

export function Media({
  threadId,
  media,
  children,
  assistant = false,
}: {
  threadId: string;
  media: Attachments;
  children?: React.ReactNode;
  assistant?: boolean;
}) {
  const dots = useService(Dots);
  const panel = Workspace.usePanel();
  const body = (
    <>
      {children}
      {media.files.length > 0 && <FileList threadId={threadId} media={media} />}
      {media.picker && (
        <OptionPicker
          key={media.messageId}
          picker={media.picker}
          onPick={
            assistant
              ? (selection) =>
                  dots.choose(threadId, {
                    messageId: media.messageId,
                    selection,
                  })
              : undefined
          }
        />
      )}
    </>
  );
  return (
    <div className="dots-rich">
      {assistant
        ? (media.caption || media.files.length > 0 || media.picker) && (
            <div className="dots-chat-bubble">{body}</div>
          )
        : body}
      {media.posts?.map((post, i) => (
        <PostCard
          key={i}
          post={post}
          onOpen={(title) =>
            panel.openTab({
              tab: articleTab,
              title,
              params: { messageId: media.messageId, index: i },
            })
          }
        />
      ))}
    </div>
  );
}

function FileList({
  threadId,
  media,
}: {
  threadId: string;
  media: Attachments;
}) {
  return (
    <div className="dots-files">
      {media.files.map((file, i) => {
        const query = new URLSearchParams({
          thread: threadId,
          message: media.messageId,
          file: file.id,
        });
        const src = "/api/v1/plugins/bb--dots/http/attachment?" + query;
        return <FileLink key={src + ":" + i} file={file} src={src} />;
      })}
    </div>
  );
}

function UserMessage({
  threadId,
  messageSeq,
  Original,
  media,
}: Pick<AgentMessageProps, "threadId" | "messageSeq" | "Original"> & {
  media?: Attachments;
}) {
  const { data, status } = useObserve(useService(Dots).callHistory(threadId));
  const detail = status !== "error" && data?.[messageSeq];
  return detail || media ? (
    <Original>
      {detail && <CallBubble detail={detail} />}
      {media && (
        <Media threadId={threadId} media={media}>
          {!detail && media.caption}
        </Media>
      )}
    </Original>
  ) : (
    <Original />
  );
}

function together(
  message: AgentMessageSummary,
  neighbor: AgentMessageSummary | null,
) {
  return (
    neighbor?.role === "assistant" &&
    Math.abs(message.createdAt - neighbor.createdAt) < 30 * 60 * 1000 &&
    new Date(message.createdAt).toDateString() ===
      new Date(neighbor.createdAt).toDateString()
  );
}

export function ChatMessage({
  Original,
  threadId,
  messageSeq,
  message,
  nextMessage,
  content,
  actions,
}: AgentMessageProps) {
  const { data, status } = useObserve(useService(Dots).attachments(threadId));
  const media = status === "error" ? undefined : data?.[messageSeq];
  if (message.role === "user")
    return (
      <UserMessage
        threadId={threadId}
        messageSeq={messageSeq}
        Original={Original}
        media={media}
      />
    );
  return (
    <div
      className="dots-chat"
      data-continues={together(message, nextMessage) || undefined}
    >
      {media ? (
        <Media assistant threadId={threadId} media={media}>
          {media.caption && <Ui.Markdown content={media.caption} />}
        </Media>
      ) : (
        <div className="dots-chat-bubble">{content}</div>
      )}
      <div className="dots-chat-actions">{actions}</div>
    </div>
  );
}
