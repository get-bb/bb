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
  previousMessage,
  nextMessage,
  content,
  actions,
}: AgentMessageProps) {
  return (
    <div className="bots-chat">
      <div
        className="bots-chat-bubble"
        data-continued={together(message, previousMessage) || undefined}
        data-continues={together(message, nextMessage) || undefined}
      >
        {content}
      </div>
      <div className="bots-chat-actions">{actions}</div>
    </div>
  );
}
