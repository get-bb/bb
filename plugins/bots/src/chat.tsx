import type { AgentMessageProps, AgentMessageSummary } from "@get-bb/plugin/ui";
import type { Task } from "./tasks.js";
import "./chat.css";

export function TypingBubble({
  tasks,
}: {
  tasks: readonly Task[] | undefined;
}) {
  if (!tasks || tasks.some((task) => task.run !== null)) return null;
  return (
    <div
      className="bots-chat"
      role="status"
      aria-label="Waiting for a Bot reply"
    >
      <div className="bots-chat-bubble bots-typing" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
    </div>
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
