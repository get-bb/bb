import type { AgentMessageProps, AgentMessageSummary } from "@get-bb/plugin/ui";
import { useObserve, useService } from "@get-bb/plugin/app";
import { Dots, type CallSummary } from "../contract";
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

function UserMessage({
  threadId,
  messageSeq,
  Original,
}: Pick<AgentMessageProps, "threadId" | "messageSeq" | "Original">) {
  const { data, status } = useObserve(useService(Dots).callHistory(threadId));
  const detail = status !== "error" && data?.[messageSeq];
  return detail ? (
    <Original>
      <CallBubble detail={detail} />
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
  if (message.role === "user")
    return (
      <UserMessage
        threadId={threadId}
        messageSeq={messageSeq}
        Original={Original}
      />
    );
  return (
    <div
      className="dots-chat"
      data-continues={together(message, nextMessage) || undefined}
    >
      <div className="dots-chat-bubble">{content}</div>
      <div className="dots-chat-actions">{actions}</div>
    </div>
  );
}
