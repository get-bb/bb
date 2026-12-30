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
  Original,
  message,
  nextMessage,
  content,
  actions,
}: AgentMessageProps) {
  if (message.role === "user") return <Original />;
  return (
    <div
      className="bots-chat"
      data-continues={together(message, nextMessage) || undefined}
    >
      <div className="bots-chat-bubble">{content}</div>
      <div className="bots-chat-actions">{actions}</div>
    </div>
  );
}
