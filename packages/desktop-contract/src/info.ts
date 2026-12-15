import type { BbDesktopServerChoice, BbDesktopServerList } from "./servers.js";
import { z } from "zod";
import type { BbDesktopBrowserApi } from "./browser.js";
import type { BbDesktopWindowFindRequest } from "./find.js";
import { bbDesktopVersionFeedPlatformSchema } from "./version-feed.js";
import type { AppCommandId } from "@bb/domain";

const isoUtcDateTimeSchema = z.iso.datetime();

const bbDesktopDownloadStateSchema = z.enum([
  "idle",
  "downloading",
  "downloaded",
  "failed",
]);

export const bbDesktopInfoSchema = z.object({
  downloadState: bbDesktopDownloadStateSchema.optional(),
  lastCheckedAt: isoUtcDateTimeSchema.nullable(),
  latestVersion: z.string().min(1).nullable(),
  pendingVersion: z.string().min(1).nullable(),
  platform: bbDesktopVersionFeedPlatformSchema,
  serverDaemonLogsAvailable: z.boolean().optional(),
  updateAvailable: z.boolean(),
  updateDownloaded: z.boolean(),
  version: z.string().min(1),
});
export type BbDesktopInfo = z.infer<typeof bbDesktopInfoSchema>;

export const bbDesktopWindowStateSchema = z
  .object({
    isFullScreen: z.boolean(),
  })
  .strict();
export type BbDesktopWindowState = z.infer<typeof bbDesktopWindowStateSchema>;

export const bbDesktopThemeSchema = z.enum(["system", "light", "dark"]);
export type BbDesktopTheme = z.infer<typeof bbDesktopThemeSchema>;

export const bbDesktopClipboardContentSchema = z
  .object({
    text: z.string(),
    html: z.string().optional(),
  })
  .strict();
export type BbDesktopClipboardContent = z.infer<
  typeof bbDesktopClipboardContentSchema
>;

export const bbDesktopClipboardPngSchema = z
  .object({
    dataUrl: z
      .string()
      .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/)
      .max(64 * 1024 * 1024),
  })
  .strict();
export type BbDesktopClipboardPng = z.infer<typeof bbDesktopClipboardPngSchema>;

export const bbDesktopPairServerRequestSchema = z
  .object({ code: z.string().min(1).max(64) })
  .strict();
export type BbDesktopPairServerRequest = z.infer<
  typeof bbDesktopPairServerRequestSchema
>;

export const BB_DESKTOP_PAIR_SERVER_NOT_DEVICE_TARGET = "not_device_target";

export const bbDesktopPairServerResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true) }).strict(),
  z
    .object({
      ok: z.literal(false),
      code: z.string(),
      message: z.string(),
    })
    .strict(),
]);
export type BbDesktopPairServerResult = z.infer<
  typeof bbDesktopPairServerResultSchema
>;

export const bbDesktopZoomCommandSchema = z.enum(["in", "out", "reset"]);
export type BbDesktopZoomCommand = z.infer<typeof bbDesktopZoomCommandSchema>;
export const BB_DESKTOP_MIN_ZOOM_PERCENT = 50;
export const BB_DESKTOP_MAX_ZOOM_PERCENT = 300;

export type BbDesktopInfoChangeHandler = (info: BbDesktopInfo) => void;
export type BbDesktopInfoUnsubscribe = () => void;
export type BbDesktopWindowStateChangeHandler = (
  state: BbDesktopWindowState,
) => void;
export type BbDesktopZoomChangeHandler = (zoomFactor: number) => void;
export type BbDesktopOpenNewTabHandler = () => void;
export type BbDesktopAppCommandHandler = (command: AppCommandId) => void;
export type BbDesktopCloseWindowRequestHandler = () => boolean;

export interface BbDesktopAttentionThreads {
  pendingThreadIds: string[];
  unreadThreadIds: string[];
}

export interface BbDesktopApi extends BbDesktopInfo {
  browser: BbDesktopBrowserApi;
  getServerChoices?(): Promise<BbDesktopServerChoice[]>;
  listServerChoices?(): Promise<BbDesktopServerChoice[]>;
  onServerChoicesChange?(
    listener: (choices: BbDesktopServerChoice[]) => void,
  ): () => void;
  getServerList?(): Promise<BbDesktopServerList>;
  onServerListChange?(
    listener: (list: BbDesktopServerList) => void,
  ): () => void;
  selectServer?(id: string): void;
  addServer?(): void;
  signInToConnect?(): void;
  checkForUpdates(): Promise<BbDesktopInfo>;
  getInfo(): Promise<BbDesktopInfo>;
  focusWindow?(): void;
  setAttentionThreads?(threads: BbDesktopAttentionThreads): void;
  getWindowState?(): Promise<BbDesktopWindowState>;
  installUpdate(): Promise<void>;
  macosTrafficLightInset?: number;
  macosTrafficLightTopInset?: number;
  onChange(listener: BbDesktopInfoChangeHandler): BbDesktopInfoUnsubscribe;
  onWindowStateChange?(
    listener: BbDesktopWindowStateChangeHandler,
  ): BbDesktopInfoUnsubscribe;
  onZoomChange?(listener: BbDesktopZoomChangeHandler): BbDesktopInfoUnsubscribe;
  zoom?(command: BbDesktopZoomCommand): void;
  onOpenNewTab?(listener: BbDesktopOpenNewTabHandler): BbDesktopInfoUnsubscribe;
  onAppCommand?(listener: BbDesktopAppCommandHandler): BbDesktopInfoUnsubscribe;
  onCloseWindowRequest?(
    listener: BbDesktopCloseWindowRequestHandler,
  ): BbDesktopInfoUnsubscribe;
  openWindowFind?(request: BbDesktopWindowFindRequest): void;
  openDataDirectory?(): Promise<void>;
  openExternalUrl(url: string): void;
  openApplicationUrl?(url: string): Promise<void>;
  openServerDaemonLogs?(): Promise<void>;
  pairServer?(
    request: BbDesktopPairServerRequest,
  ): Promise<BbDesktopPairServerResult>;
  reloadWindow?(): void;
  setSplitNavigationEnabled?(
    enabled: boolean,
    directionalCommands?: readonly AppCommandId[],
  ): void;
  setTheme(theme: BbDesktopTheme): void;
  writeClipboard?(content: BbDesktopClipboardContent): Promise<void>;
  copyPng?(content: BbDesktopClipboardPng): Promise<void>;
}
