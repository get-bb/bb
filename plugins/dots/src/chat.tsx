import { Ui, Workspace } from "@get-bb/plugin";
import type { AgentMessageProps } from "@get-bb/plugin/ui";
import { useObserve, useService } from "@get-bb/plugin/app";
import { AgentChat } from "bb-plugin-bb--agent-chat/contract";
import { Dots, type CallSummary, type Attachments } from "../contract";
import { PostCard } from "./cards";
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

function Extras({
  threadId,
  media: { files, messageId, picker },
  canPick = false,
}: {
  threadId: string;
  media: Attachments;
  canPick?: boolean;
}) {
  const dots = useService(Dots);
  async function pick(selection: number) {
    const sent = await dots
      .choose(threadId, { messageId, selection })
      .catch(() => false);
    if (!sent)
      throw new Error(
        "Couldn’t send this choice. Check the thread and your access.",
      );
  }
  return (
    <>
      <AgentChat.Files
        files={files.map((file) => ({
          ...file,
          src:
            "/api/v1/plugins/bb--dots/http/attachment?" +
            new URLSearchParams({
              thread: threadId,
              message: messageId,
              file: file.id,
            }),
        }))}
      />
      {picker && (
        <AgentChat.Options
          key={messageId}
          options={picker.options.map((label) => ({ label }))}
          selected={picker.selected}
          onPick={canPick ? pick : undefined}
        />
      )}
    </>
  );
}

function Posts({ media }: { media: Attachments }) {
  const panel = Workspace.usePanel();
  return media.posts?.map((post, i) => (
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
  ));
}

export function Media({
  threadId,
  media,
  children,
}: {
  threadId: string;
  media: Attachments;
  children?: React.ReactNode;
}) {
  return (
    <div className="dots-rich">
      {children}
      <Extras threadId={threadId} media={media} />
      <Posts media={media} />
    </div>
  );
}

export function ChatMessage({
  threadId,
  messageSeq,
  content,
  ...message
}: AgentMessageProps) {
  const dots = useService(Dots);
  const attachments = useObserve(dots.attachments(threadId));
  const history = useObserve(dots.callHistory(threadId));
  const mine = message.message.role === "user";
  const media =
    attachments.status === "error" ? undefined : attachments.data?.[messageSeq];
  const call =
    mine && history.status !== "error" ? history.data?.[messageSeq] : undefined;
  const caption = call ? "" : media?.caption;
  const rich =
    call || caption || media?.files.length || media?.picker ? (
      <div className="grid grid-cols-1 gap-2">
        {call && <CallBubble detail={call} />}
        {caption &&
          (mine ? <div>{caption}</div> : <Ui.Markdown content={caption} />)}
        {media && <Extras threadId={threadId} media={media} canPick={!mine} />}
      </div>
    ) : null;
  return (
    <AgentChat.Message
      {...message}
      below={
        media?.posts?.length ? (
          <div className="dots-rich">
            <Posts media={media} />
          </div>
        ) : null
      }
    >
      {media || call ? rich : content}
    </AgentChat.Message>
  );
}
