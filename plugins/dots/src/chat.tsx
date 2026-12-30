import type { AgentMessageProps, AgentMessageSummary } from "@get-bb/plugin/ui";
import "./chat.css";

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
  message,
  nextMessage,
  content,
  actions,
}: AgentMessageProps) {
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
