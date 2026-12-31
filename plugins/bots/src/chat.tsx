import { useState, type ReactNode } from "react";
import type { AgentMessageProps, AgentMessageSummary } from "@get-bb/plugin/ui";
import type { Task } from "./tasks.js";
import "./chat.css";

export function Thinking({
  tasks,
  portrait,
}: {
  tasks: readonly Task[] | undefined;
  portrait: ReactNode;
}) {
  if (!tasks || tasks.some((task) => task.run !== null)) return null;
  return (
    <div className="bots-doing" role="status">
      <span>{portrait}</span>
      <span className="bots-thinking text-sm">Thinking</span>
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
  message,
  previousMessage,
  nextMessage,
  content,
  actions,
}: AgentMessageProps) {
  const [arriving] = useState(() => Date.now() - message.createdAt < 3000);
  if (message.role === "user")
    return (
      <>
        <div
          className="bots-chat-bubble text-sm leading-relaxed text-foreground"
          data-mine
          data-arriving={arriving || undefined}
        >
          {content}
        </div>
        <div className="bots-chat-mine-actions">{actions}</div>
      </>
    );
  return (
    <div
      className="bots-chat"
      data-arriving={arriving || undefined}
      data-follows={together(message, previousMessage) || undefined}
      data-continues={together(message, nextMessage) || undefined}
    >
      <div className="bots-chat-bubble">{content}</div>
      <div className="bots-chat-actions">{actions}</div>
    </div>
  );
}
