import type { ReactNode } from "react";
import type { AgentMessageProps } from "@get-bb/plugin/ui";
import { AgentChat } from "bb-plugin-bb--agent-chat/contract";
import type { Task } from "./tasks.js";

export function Thinking({
  tasks,
  portrait,
  action = null,
}: {
  tasks: readonly Task[] | undefined;
  portrait: ReactNode;
  action?: string | null;
}) {
  if (!tasks || tasks.some((task) => task.run !== null)) return null;
  return <AgentChat.Working portrait={portrait} label={action ?? undefined} />;
}

export function ChatMessage({ content, ...message }: AgentMessageProps) {
  return <AgentChat.Message {...message}>{content}</AgentChat.Message>;
}
