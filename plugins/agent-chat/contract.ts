import type { ReactNode } from "react";
import { component, defineService } from "@get-bb/plugin";
import type { AgentMessageProps } from "@get-bb/plugin/ui";

export interface MessageProps extends Pick<
  AgentMessageProps,
  "message" | "previousMessage" | "nextMessage" | "actions"
> {
  children?: ReactNode;
  below?: ReactNode;
}

export interface WorkingProps {
  portrait: ReactNode;
  label?: string;
}

export interface FilesProps {
  files: readonly {
    id: string;
    name: string;
    preview: boolean;
    src: string;
  }[];
  unavailable?: string;
}

export interface OptionsProps {
  options: readonly { label: string; detail?: string | null }[];
  selected: number | null;
  answer?: string | null;
  onPick?: (index: number) => Promise<unknown>;
}

export interface ReactionsProps {
  values: readonly string[];
}

export const AgentChat = defineService(
  "bb--agent-chat/view",
  {
    Message: component<MessageProps>(),
    Working: component<WorkingProps>(),
    Files: component<FilesProps>(),
    Options: component<OptionsProps>(),
    Reactions: component<ReactionsProps>(),
  },
  { on: "app" },
);
