import { defineService, local } from "./contract.js";

export interface ThreadTarget {
  readonly threadId: string;
  readonly projectId: string;
  readonly parentThreadId: string | null;
  readonly environmentId: string | null;
  readonly sectionId: string | null;
  readonly pinnedAt: number | null;
  readonly archivedAt: number | null;
  readonly isUnread: boolean;
  readonly isHidden: boolean;
}
export interface MenuChoice {
  id: string;
  label: string;
  icon?: string;
  selected?: boolean;
  disabled?: boolean;
}
export interface ThreadOption {
  label: string;
  icon: string;
  detail?: string;
  variant?: "default" | "destructive";
  disabled?: boolean;
  choices?: { heading?: string; hint?: string; items: readonly MenuChoice[] };
  run(input: {
    value?: string;
    requestRename(threadId: string): void;
  }): void | Promise<void>;
}
interface Registration {
  id: string;
  title: string;
  order?: number;
}
export interface ThreadMenu extends Registration {
  group: string;
  icon: string;
  placement?: "header" | "menu";
  item(target: ThreadTarget): ThreadOption | null;
  bulkItem?(targets: readonly ThreadTarget[]): ThreadOption | null;
}
export interface MessageTarget {
  readonly threadId: string;
  readonly messageId: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly messageSeq: number;
  readonly sourceSeqEnd: number;
  readonly settled: boolean;
  readonly canEdit: boolean;
}
export interface MessageSelection extends MessageTarget {
  readonly selection: { readonly text: string; readonly markdown: string };
}
export interface MessageOption {
  label: string;
  icon?: string;
  disabled?: boolean;
  run(input: {
    invokedFrom: "button" | "menu" | "selection";
    confirm(): void;
    requestEdit?(): void;
  }): void | Promise<void>;
}
export interface MessageMenu extends Registration {
  group?: string;
  icon?: string;
  surfaces?: readonly ("thread-view" | "embedded-chat")[];
  placement?: "inline" | "menu";
  item?(target: MessageTarget): MessageOption | null;
  selectionItem?(target: MessageSelection): MessageOption | null;
}

export const ThreadMenus = defineService(
  "threads/menus",
  {
    register: local<(menu: ThreadMenu) => void>(),
  },
  { on: "app" },
);
export const MessageMenus = defineService(
  "threads/message-menus",
  {
    register: local<(menu: MessageMenu) => void>(),
  },
  { on: "app" },
);
