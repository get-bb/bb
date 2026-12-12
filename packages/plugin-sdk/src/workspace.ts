import type { PluginBbSdk, BbNavigate } from "@get-bb/plugin-sdk";
import type { Observable } from "./client.js";
import type { ResourceSnapshot } from "./resources.js";
type Threads = PluginBbSdk["threads"];
type Tabs = Threads["tabs"];
type TabState = Awaited<ReturnType<Tabs["get"]>>;
type Read = { signal?: AbortSignal };
export interface Workspace {
  thread(id: string): WorkspaceThread;
}
export interface WorkspaceThread {
  readonly id: string;
  open(
    options?: Partial<Omit<Parameters<Threads["open"]>[0], "threadId">>,
  ): ReturnType<Threads["open"]>;
  pane(
    action: Parameters<Threads["paneAction"]>[0]["action"],
  ): ReturnType<Threads["paneAction"]>;
  readonly tabs: {
    get(options?: Read): Promise<TabState>;
    update(
      changes: Omit<Parameters<Tabs["update"]>[0], "threadId">,
    ): ReturnType<Tabs["update"]>;
  };
}
export interface WorkspaceSnapshot {
  readonly focusedPaneId: string | null;
  readonly panes: readonly {
    readonly id: string;
    readonly threadId: string | null;
    readonly kind: "thread" | "new-thread" | "plugin-panel" | "plugin-detail";
  }[];
}
export interface AppWorkspace {
  observe(): Observable<WorkspaceSnapshot>;
  thread(id: string): AppWorkspaceThread;
}
export interface AppWorkspaceThread {
  readonly id: string;
  open(options?: Parameters<BbNavigate["toThread"]>[1]): void;
  focus(): void;
  readonly tabs: { observe(): Observable<ResourceSnapshot<TabState>> };
}
