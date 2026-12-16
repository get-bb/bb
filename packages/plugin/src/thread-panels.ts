import { defineService, local } from "./contract.js";
import type { FilePathEntry } from "./workspace.js";

export interface OpenThread {
  split?: "right" | "down" | "left" | "top" | "replace";
  file: {
    source: "workspace" | "thread-storage" | "host";
    path: string;
    lineNumber: number | null;
  } | null;
}
export type PaneAction =
  | "maximize"
  | "restore"
  | "toggle"
  | "spotlight"
  | "clear-spotlight";
type Delivery = Promise<{ delivered: number }>;
export const ThreadNavigation = defineService("threads/navigation", {
  open: local<(threadId: string, input: OpenThread) => Delivery>(),
  pane: local<(threadId: string, action: PaneAction) => Delivery>(),
});

type Preview = {
  path: string;
  lineRange: { startLineNumber: number; endLineNumber: number } | null;
};
type Workspace = Preview & {
  source:
    | { kind: "working-tree" }
    | { kind: "head" }
    | { kind: "merge-base"; ref: string };
  statusLabel: "deleted" | null;
};
type Address = { environmentId: string | null; threadId: string | null };
type Opener = Address &
  (
    | {
        kind: "workspace-file-preview";
        projectId: string | null;
        tab: Workspace;
      }
    | { kind: "host-file-preview"; hostId: string | null; tab: Preview }
    | { kind: "thread-storage-file-preview"; threadId: string; tab: Preview }
  );
type TerminalTarget =
  | { kind: "thread"; threadId: string; environmentId?: string }
  | { kind: "environment"; environmentId: string }
  | { kind: "host_path"; hostId: string; cwd: string | null };
export type ThreadTab = { id: string } & (
  | { kind: "thread-info" | "git-diff" | "new-tab" }
  | { kind: "plugin-fixed"; pluginId: string; tabId: string }
  | {
      kind: "plugin-panel";
      actionId: string;
      fileOpenerOwner?: Opener;
      paramsJson: string | null;
      pluginId: string;
      title: string;
    }
  | (Workspace & {
      kind: "workspace-file-preview";
      projectId: string | null;
      environmentId: string | null;
    })
  | (Address & Preview & { kind: "host-file-preview"; hostId: string | null })
  | (Address &
      Preview & { kind: "thread-storage-file-preview"; isPinned: boolean })
  | {
      kind: "attachment-file-preview";
      name: string;
      path: string;
      projectId: string;
    }
  | {
      kind: "browser";
      environmentId: string | null;
      desktopTarget?: {
        hostId: string;
        instanceId: string;
        generation: string;
      };
      title: string | null;
      url: string;
    }
  | {
      kind: "side-chat";
      sourceMessageText: string;
      sourceSeqEnd: number | null;
      threadId: string | null;
      title: string;
    }
  | { kind: "terminal"; terminalId: string; target?: TerminalTarget }
);
export type TabState = { revision: number; tabs: ThreadTab[] };
export const ThreadTabs = defineService("threads/tabs", {
  get: local<(threadId: string, signal?: AbortSignal) => Promise<TabState>>(),
  update:
    local<
      (
        threadId: string,
        input: { expectedRevision: number; tabs: ThreadTab[] },
      ) => Promise<TabState>
    >(),
});

type Filter = { query?: string; limit?: number };
type Page = { truncated: boolean; storageRootPath: string };
export const ThreadStorage = defineService("threads/storage", {
  location:
    local<
      (
        threadId: string,
        signal?: AbortSignal,
      ) => Promise<{ hostId: string; storageRootPath: string }>
    >(),
  files:
    local<
      (
        threadId: string,
        input: Filter,
        signal?: AbortSignal,
      ) => Promise<Page & { files: { path: string; name: string }[] }>
    >(),
  paths:
    local<
      (
        threadId: string,
        input: Filter & { includeFiles: boolean; includeDirectories: boolean },
        signal?: AbortSignal,
      ) => Promise<Page & { paths: Omit<FilePathEntry, "rootPath">[] }>
    >(),
});
