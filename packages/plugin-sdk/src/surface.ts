import type { BbNavigate } from "@get-bb/plugin-sdk";

type Preview = Parameters<BbNavigate["experimental_openFilePreview"]>[0];
type PlainTarget<T> = T extends { kind: "workspace" }
  ? Omit<T, "experimental_ref"> & { ref?: string }
  : T;
export type LiveFileTarget = PlainTarget<Preview["target"]>;
export type FilePreviewOptions = Omit<Preview, "target"> & {
  target: LiveFileTarget;
};
/** bb's own Archive and Delete, for any threads. */
export interface ThreadRequests {
  /**
   * Archive threads the way bb's menus do: ask when children would go too, close
   * their panes and offer Undo. Resolves when it is done or the user cancelled.
   */
  requestArchive(threadIds: readonly string[]): Promise<void>;
  /** Delete threads the way bb's menus do. It always asks first. */
  requestDelete(threadIds: readonly string[]): Promise<void>;
}

export interface Navigation {
  openFilePreview(options: FilePreviewOptions): boolean;
  openFileExternally(options: Omit<FilePreviewOptions, "opener">): boolean;
  openTerminal: BbNavigate["experimental_openTerminal"];
  toThread: BbNavigate["toThread"];
  toProject: BbNavigate["toProject"];
  toPluginPanel(
    path: string,
    options?: { subPath?: string; replace?: boolean; search?: string },
  ): void;
  openUrl: BbNavigate["openUrl"];
  toSettings: BbNavigate["experimental_toSettings"];
  toPluginManagement: BbNavigate["experimental_toPluginManagement"];
  threadHref: BbNavigate["experimental_threadHref"];
  settingsHref: BbNavigate["experimental_settingsHref"];
}

type Draft = import("@get-bb/plugin-sdk").PluginComposerApi;
type ComposerApi = import("./slot-contracts.js").ComposerApi;
export type ComposeOptions = Omit<
  NonNullable<Parameters<BbNavigate["toCompose"]>[0]>,
  "experimental_replacePrompt"
> & { replacePrompt?: boolean };
export interface Composer {
  /**
   * The composer that the person is using, or null. Call it when an action runs: the
   * result stays that composer when the person moves on.
   */
  active(): ComposerApi | null;
  open(options?: ComposeOptions): void;
  insert(...args: Parameters<Draft["insert"]>): boolean;
  focus(): boolean;
}
