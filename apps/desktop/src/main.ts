import { resolveBbAppRuntimeState } from "../../../packages/bb-app/src/launcher.js";
import { pathToFileURL } from "node:url";
import { spawnHostProcess as spawn, hostToolchain } from "@bb/process-utils";
import { openApplicationUrl } from "./application-url.js";
import { createDesktopLogger } from "./desktop-logger.js";
import { createDesktopQuitController } from "./desktop-quit.js";
import { attachServerUpdateControl } from "./server-update-control.js";
import { registerServerChoiceIpc } from "./server-choice-ipc.js";
import { randomUUID } from "node:crypto";
import { accessSync, constants as fsConstants } from "node:fs";
import { arch, homedir, hostname, release, type as osType } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  app,
  autoUpdater as nativeAutoUpdater,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  powerMonitor,
  net,
  safeStorage,
  session,
  shell,
  webContents as electronWebContents,
  type IpcMainInvokeEvent,
  type MessageBoxOptions,
  type WebContents,
} from "electron";
import { autoUpdater } from "electron-updater";
import {
  APP_SURFACE_DESKTOP,
  APP_SURFACE_ENV_NAME,
} from "@bb/config/app-surface";
import { findMachineServiceFile } from "@bb/config/machine-service";
import {
  DEFAULT_CONNECT_BASE_URL,
  deriveConnectBaseUrl,
  resolveDefaultConnectBaseUrl,
  serverUrlForHandle,
  type ConnectAccountSession,
  type ConnectCredential,
} from "@bb/connect-client";
import {
  appCommandIdSchema,
  appSettingsSchema,
  type AppCommandId,
  type AppKeybindings,
} from "@bb/domain";
import {
  BB_DESKTOP_PAIR_SERVER_NOT_DEVICE_TARGET,
  bbDesktopBrowserImportCookiesRequestSchema,
  bbDesktopPairServerRequestSchema,
  bbDesktopThemeSchema,
  type BbDesktopInfo,
  type BbDesktopServerList,
  type BbDesktopPairServerResult,
  type BbDesktopWindowState,
} from "@bb/desktop-contract";
import {
  desktopQuitStatusSchema,
  serverMessageLenientSchema,
  type ClientMessage,
} from "@bb/server-contract";
import { z } from "zod";
import { registerDesktopClipboardIpc } from "./desktop-clipboard.js";
import { registerDesktopAttentionIpc } from "./desktop-attention.js";
import { registerDesktopWindowFocusIpc } from "./desktop-window-focus.js";
import {
  assertPathExists,
  resolveDesktopBridgePath,
  resolveDesktopIconPath,
  resolveDesktopMachineInstallerPath,
  type DesktopPathContext,
} from "./app-paths.js";
import {
  keepMovedMachineConnected,
  MACHINE_SERVICE_INSTALL_LOG_FILE_NAME,
  MACHINE_SERVICE_NOTICE_FILE_NAME,
  runMachineInstaller,
} from "./moved-machine-service.js";
import {
  findBuiltinServerService,
  shouldRestartStaleServerService,
  startBuiltinServerService,
} from "./server-service-runtime.js";
import {
  resolveBbAppProcessRuntime,
  type BbAppProcess,
  type BbAppProcessExit,
  startBbAppProcess,
} from "./bb-process.js";
import { openExistingServerDialog } from "./existing-server-dialog.js";
import {
  readForeignRuntimeDetails,
  stopForeignRuntime,
} from "./foreign-runtime.js";
import {
  createLocalViewUrl,
  STARTUP_ACTION_CHANNEL,
  startupActionIdSchema,
  type StartupAction,
  type StartupActionId,
} from "./local-view.js";
import {
  createServerMenuItems,
  installApplicationMenu,
  type ServerMenuArgs,
} from "./menu.js";
import {
  DEFAULT_APPLICATION_MENU_ACCELERATORS,
  resolveApplicationMenuAccelerators,
} from "./desktop-menu-shortcuts.js";
import {
  clearOwnedRuntimePidFile,
  reapStaleOwnedRuntime,
  writeOwnedRuntimePidFile,
} from "./owned-runtime-supervisor.js";
import {
  probeBbServer,
  waitForCompatibleServer,
  type CompatibleServerProbeResult,
  type ServerProbeResult,
} from "./server-probe.js";
import { WebSocket as NodeWebSocket } from "ws";
import {
  createLocalServerFetch,
  ensureLocalBrowserSession,
  readLocalServerAuthorization,
} from "./local-server-access.js";
import {
  createDeviceCredentialStore,
  createDeviceSessionKeeper,
  pairDevice,
  type DeviceCredentialStore,
  type DeviceSessionKeeper,
} from "./device-access.js";
import { loadRemoteServerPage } from "./remote-server-load.js";
import {
  applyServerMove,
  createServerMovedWatcher,
  createServerMoveNoticeStore,
  ensureServerMovedRuntime,
  hasLiveBbAppLauncher,
  openServerMoveTarget,
  probeLocalServerMove,
  readServerMovedConnectCredential,
  readServerMovedLock,
  SERVER_MOVE_COMMIT_INTERVAL_MS,
  SERVER_MOVE_COMMIT_TIMEOUT_MS,
  SERVER_MOVE_DESTINATION_INTERVAL_MS,
  SERVER_MOVE_DESTINATION_TIMEOUT_MS,
  SERVER_MOVE_NOTICE_FILE_NAME,
  SERVER_MOVED_POLL_INTERVAL_MS,
  SERVER_MOVED_WATCH_DEBOUNCE_MS,
  waitForCommittedServerMove,
  waitForServerMoveDestination,
  type DesktopServerMove,
  type ServerMovedNotice,
  type ServerMovedWatcher,
  type ServerMoveNoticeStore,
} from "./server-moved.js";
import {
  BUILTIN_SERVER_NAME,
  createServerTargetStore,
  SERVER_TARGET_FILE_NAME,
  type ConnectServerRef,
  type ServerTargetStore,
} from "./server-target.js";
import { buildDesktopServerChoices, customServerId } from "./server-list.js";
import { openServerUrlDialog } from "./server-url-dialog.js";
import {
  createConnectServerSync,
  type ConnectAccountServer,
  type ConnectServerSync,
  type ConnectServerSyncSkipReason,
} from "./connect-server-sync.js";
import {
  createAccountCookieSource,
  createCredentialCookieSource,
  createLocalServerCookieSource,
  installConnectDesktopSession,
  type ConnectDesktopSessionResult,
} from "./connect-desktop-session.js";
import {
  createConnectCredentialCache,
  type ConnectCredentialCache,
} from "./connect-credential-cache.js";
import { enrollDesktopMachine } from "./connect-machine-enrollment.js";
import {
  createConnectSessionRenewal,
  type ConnectSessionRenewal,
} from "./connect-session-renewal.js";
import { registerDesktopShutdownSignalHandlers } from "./desktop-shutdown.js";
import {
  createDesktopWindowFactory,
  type DesktopBrowserWindow,
  type DesktopBrowserWindowCreator,
  type DesktopWindowFactory,
} from "./desktop-window-factory.js";
import {
  hasLinuxWindowArgument,
  LINUX_FRAMELESS_WINDOW_ARGUMENT,
  LINUX_TRANSPARENT_WINDOW_ARGUMENT,
} from "./desktop-linux-window-options.js";
import {
  createDesktopAboutDialogOptions,
  createDesktopAboutPanelOptions,
  type DesktopAboutFacts,
} from "./desktop-about-panel.js";
import { registerDesktopContextMenu } from "./desktop-context-menu.js";
import {
  getDesktopVersion,
  resolveBbDesktopPlatform,
} from "./desktop-platform.js";
import { createDesktopUpdateService } from "./desktop-update-check.js";
import {
  createDesktopUpdateFeedUrl,
  DESKTOP_RELEASE_CHANNEL,
  DESKTOP_RELEASE_INFO,
  resolveDesktopUpdateSupport,
} from "./desktop-update-provider.js";
import type { DesktopUpdateService } from "./desktop-update-scheduler.js";
import {
  createDesktopAutoUpdateService,
  createElectronAutoUpdaterAdapter,
  shouldEnableDesktopAutoUpdate,
  type DesktopAutoUpdateService,
} from "./desktop-auto-update.js";
import { mergeDesktopUpdateInfo } from "./desktop-update-info.js";
import {
  BB_DESKTOP_CHECK_FOR_UPDATES_CHANNEL,
  BB_DESKTOP_GET_INFO_CHANNEL,
  BB_DESKTOP_INFO_CHANGED_CHANNEL,
  BB_DESKTOP_INSTALL_UPDATE_CHANNEL,
  BB_DESKTOP_OPEN_EXTERNAL_URL_CHANNEL,
  BB_DESKTOP_OPEN_APPLICATION_URL_CHANNEL,
  BB_DESKTOP_SET_THEME_CHANNEL,
  BB_DESKTOP_ZOOM_COMMAND_CHANNEL,
} from "./desktop-update-ipc.js";
import {
  BB_DESKTOP_SERVER_CHOICES_CHANGED_CHANNEL,
  BB_DESKTOP_APP_COMMAND_CHANNEL,
  BB_DESKTOP_OPEN_WINDOW_FIND_CHANNEL,
  BB_DESKTOP_PAIR_SERVER_CHANNEL,
  BB_DESKTOP_RELOAD_WINDOW_CHANNEL,
  BB_DESKTOP_SET_SPLIT_NAVIGATION_ENABLED_CHANNEL,
  BB_DESKTOP_CLOSE_WINDOW_REQUEST_CHANNEL,
  BB_DESKTOP_CLOSE_WINDOW_RESPONSE_CHANNEL,
  BB_DESKTOP_GET_WINDOW_STATE_CHANNEL,
  BB_DESKTOP_OPEN_NEW_TAB_CHANNEL,
  BB_DESKTOP_OPEN_DATA_DIRECTORY_CHANNEL,
  BB_DESKTOP_OPEN_SERVER_DAEMON_LOGS_CHANNEL,
  BB_DESKTOP_WINDOW_STATE_CHANGED_CHANNEL,
  CLOSE_WINDOW_REQUEST_TIMEOUT_MS,
} from "./desktop-window-command-ipc.js";
import {
  BB_BROWSER_PARTITION,
  createDesktopBrowserViewManager,
  type DesktopBrowserViewManager,
} from "./desktop-browser-view.js";
import { removeLegacyAutomationPartitions } from "./desktop-browser-legacy-partitions.js";
import { resolveDesktopBrowserAppCommand } from "./desktop-browser-shortcuts.js";
import { registerDesktopBrowserIpc } from "./desktop-browser-main-ipc.js";
import { resolveDesktopExternalUrl } from "./desktop-external-url.js";
import {
  createDesktopFindViewManager,
  type DesktopFindViewManager,
} from "./desktop-find-view.js";
import { createBrowserImportService } from "./browser-import/browser-import.js";
import { readMacAppIcon } from "./browser-import/mac-app-icon.js";
import {
  createDesktopBrowserBroker,
  type DesktopBrowserBroker,
} from "./desktop-browser-broker.js";
import { createDesktopBrowserBrokerClient } from "./desktop-browser-broker-client.js";
import {
  bbDesktopBrowserTabRefSchema,
  bbDesktopZoomCommandSchema,
  bbDesktopWindowFindRequestSchema,
  type BbDesktopZoomCommand,
} from "@bb/desktop-contract";
import { nextZoomFactor } from "./desktop-zoom.js";
import {
  BB_DESKTOP_BROWSER_TARGET_CHANNEL,
  BB_DESKTOP_BROWSER_GET_CONTROL_CHANNEL,
  BB_DESKTOP_BROWSER_RELEASE_CONTROL_CHANNEL,
  BB_DESKTOP_BROWSER_LIST_IMPORT_SOURCES_CHANNEL,
  BB_DESKTOP_BROWSER_IMPORT_COOKIES_CHANNEL,
  BB_DESKTOP_BROWSER_OPEN_FULL_DISK_ACCESS_SETTINGS_CHANNEL,
} from "./desktop-browser-ipc.js";
import { parseDesktopSystemConfig } from "./desktop-system-config.js";
import {
  STARTUP_RELOAD_KEYBINDINGS,
  resolveDesktopReloadShortcut,
} from "./desktop-reload-shortcut.js";
import { guardMenuBarAgainstShiftAlt } from "./menu-bar-alt-guard.js";
import {
  type RendererCrashRecovery,
  watchRendererCrashes,
} from "./desktop-renderer-recovery.js";
import {
  createLogTailer,
  createLogLineBuffer,
  createLogViewerViewUrl,
  LOG_VIEWER_IPC_BATCH_INTERVAL_MS,
  LOG_VIEWER_IPC_BATCH_LINE_LIMIT,
  type LogLineBuffer,
  type LogTailer,
} from "./log-viewer.js";
import {
  LOG_VIEWER_APPEND_CHANNEL,
  LOG_VIEWER_COPY_CHANNEL,
  LOG_VIEWER_OPEN_LOGS_FOLDER_CHANNEL,
  LOG_VIEWER_SNAPSHOT_CHANNEL,
  LOG_VIEWER_VISIBLE_LINE_LIMIT,
  type LogViewerLine,
  type LogViewerCopyRequest,
  type LogViewerOpenLogsFolderResult,
} from "./log-viewer-contract.js";
import {
  ATTACH_PROBE_TIMEOUT_MS,
  DEFAULT_BB_SERVER_URL,
  PROCESS_LOG_LINE_LIMIT,
  STARTUP_POLL_INTERVAL_MS,
  STARTUP_TIMEOUT_MS,
  type RuntimeOwnership,
  type WindowStateKey,
} from "./types.js";
import {
  createWindowsInstallerWaitCommand,
  waitForWindowsInstaller,
} from "./windows-installer.js";

const OWNED_RUNTIME_STOP_TIMEOUT_MS = 6_000;
const OWNED_RUNTIME_KILL_TIMEOUT_MS = 1_000;
const FOREIGN_RUNTIME_STOP_TIMEOUT_MS = 15_000;
const FOREIGN_RUNTIME_KILL_TIMEOUT_MS = 3_000;
const WINDOWS_INSTALLER_WAIT_TIMEOUT_MS = 10 * 60 * 1000;
const REMOTE_SYSTEM_CONFIG_POLL_INTERVAL_MS = 5 * 60 * 1000;
const CONNECT_ACCOUNT_API_HANDLE = "connect";

interface DesktopRuntime {
  bbProcess: BbAppProcess | null;
  ownership: RuntimeOwnership;
  serverUrl: string;
  userDataPath: string | null;
}

interface LoadStartupErrorArgs {
  actions: StartupAction[];
  details: string;
  logs: string;
  title: string;
}

interface StartupErrorPage {
  actions: StartupActionId[];
  url: string;
}

interface LoadWindowUrlArgs {
  responseTimeoutMs: number | null;
  url: string;
}

interface CreateApplicationWindowArgs {
  initialUrl: string | null;
  stateKey: WindowStateKey | null;
}

interface StartOwnedRuntimeArgs {
  bridgePath: string;
  serverUrl: string;
  userDataPath: string;
}

interface OwnedRuntime {
  bbProcess: BbAppProcess;
  runtime: DesktopRuntime;
}

interface SendLogViewerSnapshotArgs {
  browserWindow: BrowserWindow;
  lines: LogViewerLine[];
  logDir: string;
}

interface LoadLogViewerWindowArgs {
  logDir: string;
  preloadPath: string;
}

type StartupRaceResult =
  | ProcessExitedStartupRaceResult
  | ServerProbeStartupRaceResult;

interface ProcessExitedStartupRaceResult {
  exit: BbAppProcessExit;
  kind: "process-exited";
}

interface ServerProbeStartupRaceResult {
  kind: "server-probe";
  result: ServerProbeResult;
}

interface ResolveDataDirFromEnvArgs {
  env: NodeJS.ProcessEnv;
  homeDir: string;
}

interface ResolveDesktopWindowUrlArgs {
  env: NodeJS.ProcessEnv;
  serverUrl: string;
}

interface ResolveDesktopUpdateFeedUrlArgs {
  env: NodeJS.ProcessEnv;
  platform: BbDesktopInfo["platform"];
}

interface SystemConfigRequestArgs {
  fetchImpl: typeof fetch;
  serverUrl: string;
}

interface SystemConfigSync {
  stop(): void;
}

const logViewerCopyRequestSchema = z
  .object({
    text: z.string(),
  })
  .strict();

let desktopWindowFactory: DesktopWindowFactory | null = null;
let desktopBrowserViewManager: DesktopBrowserViewManager | null = null;
let desktopFindViewManager: DesktopFindViewManager | null = null;
let desktopBrowserBroker: DesktopBrowserBroker | null = null;
let desktopBrowserBrokerClient: ReturnType<
  typeof createDesktopBrowserBrokerClient
> | null = null;
let currentAppKeybindings: AppKeybindings = STARTUP_RELOAD_KEYBINDINGS;
let currentApplicationMenuAccelerators = DEFAULT_APPLICATION_MENU_ACCELERATORS;
let desktopUpdateService: DesktopUpdateService | null = null;
let desktopAutoUpdateService: DesktopAutoUpdateService | null = null;
let currentRuntime: DesktopRuntime | null = null;
let currentWindowUrl: string | null = null;
let logViewerLineBuffer: LogLineBuffer | null = null;
let logViewerPreloadPath: string | null = null;
let logViewerTailer: LogTailer | null = null;
let logViewerWindow: BrowserWindow | null = null;
let systemConfigSync: SystemConfigSync | null = null;
let systemConfigRefreshToken = 0;
let refreshRemoteSystemConfig: (() => void) | null = null;
const applicationWindowWebContentsIds = new Set<number>();
const windowCrashRecoveries = new Map<number, RendererCrashRecovery>();
const splitNavigationEnabledWebContentsIds = new Set<number>();
const splitNavigationCommandsByWebContentsId = new Map<
  number,
  readonly AppCommandId[]
>();
let bbAppLoaded = false;
let startupErrorPage: StartupErrorPage | null = null;
let startupActionPending = false;
let connectSignInWindow: BrowserWindow | null = null;
let appImageRelaunchPath: string | null = null;
let quitting = false;
let serverTargetStore: ServerTargetStore | null = null;
let connectServerSync: ConnectServerSync | null = null;
let connectCredentialCache: ConnectCredentialCache | null = null;
let cachedConnectCredential: ConnectCredential | null = null;
let enrollingDesktopMachine: Promise<void> | null = null;
let connectSessionRenewal: ConnectSessionRenewal | null = null;
let serverTargetGeneration = 0;
let connectAccountServers: ConnectAccountServer[] = [];
let connectServerSyncSkipReason: ConnectServerSyncSkipReason | null = null;
let builtinServerUrl: string = DEFAULT_BB_SERVER_URL;
let desktopBridgePath: string | null = null;
let desktopUserDataPath: string | null = null;
let builtinDataDir: string | null = null;
let desktopServiceAppRoot: string | null = null;
let deviceCredentialStore: DeviceCredentialStore | null = null;
let deviceSessionKeeper: DeviceSessionKeeper | null = null;
let serverMoveNoticeStore: ServerMoveNoticeStore | null = null;
let machineServiceNoticeStore: ServerMoveNoticeStore | null = null;
let movedMachineConnection: Promise<void> | null = null;
let localServerMove: DesktopServerMove | null = null;
let serverMovedWatcher: ServerMovedWatcher | null = null;
let serverUrlDialogPreloadPath: string | null = null;
let existingServerDialogPreloadPath: string | null = null;

function resolveDesktopWindowUrl(args: ResolveDesktopWindowUrlArgs): string {
  const rawAppUrl = args.env.BB_DESKTOP_APP_URL?.trim();
  if (rawAppUrl === undefined || rawAppUrl.length === 0) {
    return args.serverUrl;
  }
  let parsedAppUrl: URL;
  try {
    parsedAppUrl = new URL(rawAppUrl);
  } catch {
    throw new Error("BB_DESKTOP_APP_URL must be a valid URL");
  }
  if (parsedAppUrl.protocol !== "http:" && parsedAppUrl.protocol !== "https:") {
    throw new Error("BB_DESKTOP_APP_URL must be an http(s) URL");
  }
  return rawAppUrl;
}

function canReplaceAppImage(appImagePath: string): boolean {
  try {
    accessSync(
      dirname(appImagePath),
      // oxlint-disable-next-line no-bitwise
      fsConstants.W_OK | fsConstants.X_OK,
    );
    return true;
  } catch {
    return false;
  }
}

function resolveDesktopUpdateFeedUrl(
  args: ResolveDesktopUpdateFeedUrlArgs,
): string {
  const rawFeedUrl = args.env.BB_DESKTOP_VERSION_FEED_URL?.trim();
  if (rawFeedUrl === undefined || rawFeedUrl.length === 0) {
    return createDesktopUpdateFeedUrl(args.platform);
  }
  return rawFeedUrl;
}

function readDesktopAboutFacts(applicationName: string): DesktopAboutFacts {
  return {
    applicationName,
    buildDate: process.env.BB_DESKTOP_BUILD_DATE ?? "",
    channel: DESKTOP_RELEASE_CHANNEL,
    commit: process.env.BB_DESKTOP_COMMIT ?? "",
    electronVersion: process.versions.electron,
    osArch: arch(),
    osRelease: release(),
    osType: osType(),
    platform: process.platform,
    pluginSdkVersion: process.env.BB_DESKTOP_PLUGIN_SDK_VERSION ?? "",
    version: getDesktopVersion(process.env.BB_DESKTOP_VERSION),
  };
}

function installAboutPanel(applicationName: string): void {
  app.setAboutPanelOptions(
    createDesktopAboutPanelOptions(readDesktopAboutFacts(applicationName)),
  );
}

async function showAboutDialog(): Promise<void> {
  const { copyButtonId, ...messageBoxOptions } =
    createDesktopAboutDialogOptions(
      readDesktopAboutFacts(app.getName()),
      Date.now(),
    );
  const parentWindow = getFocusedApplicationWindow();
  const result =
    parentWindow === null
      ? await dialog.showMessageBox(messageBoxOptions)
      : await dialog.showMessageBox(parentWindow, messageBoxOptions);
  if (result.response === copyButtonId) {
    await clipboard.writeText(messageBoxOptions.detail);
  }
}

function getCurrentDesktopInfo(): BbDesktopInfo | null {
  const info = mergeDesktopUpdateInfo({
    autoInfo: desktopAutoUpdateService?.getInfo() ?? null,
    feedInfo: desktopUpdateService?.getInfo() ?? null,
  });
  if (info === null) {
    return null;
  }
  return {
    ...info,
    serverDaemonLogsAvailable: true,
  };
}

function resolveApplicationWindow(
  webContents: WebContents,
): BrowserWindow | null {
  return BrowserWindow.fromWebContents(webContents);
}

function zoomWebContents(
  target: WebContents | null | undefined,
  command: BbDesktopZoomCommand,
): void {
  if (!target) {
    return;
  }
  if (desktopWindowFactory?.zoom(target.id, command)) return;
  target.setZoomFactor(nextZoomFactor(target.getZoomFactor(), command));
}

function sendToApplicationRenderer(
  browserWindow: BrowserWindow,
  channel: string,
  payload: unknown,
): void {
  if (!browserWindow.webContents.isDestroyed()) {
    browserWindow.webContents.send(channel, payload);
  }
}

function registerApplicationRendererReloadShortcut(
  webContents: WebContents,
): void {
  webContents.on("before-input-event", (event, input) => {
    const shortcut = resolveDesktopReloadShortcut(
      input,
      currentAppKeybindings,
      process.platform,
    );
    if (shortcut === null) {
      return;
    }
    event.preventDefault();
    const browserWindow = resolveApplicationWindow(webContents);
    if (browserWindow !== null) {
      reloadApplicationWindow(browserWindow, shortcut === "force-reload");
    }
  });
}

function reloadApplicationWindow(
  browserWindow: BrowserWindow,
  ignoreCache: boolean,
): void {
  desktopBrowserViewManager?.prepareWindowReload(browserWindow);
  if (
    windowCrashRecoveries.get(browserWindow.webContents.id)?.restoreCrashPage()
  ) {
    return;
  }
  if (ignoreCache) {
    browserWindow.webContents.reloadIgnoringCache();
  } else {
    browserWindow.webContents.reload();
  }
}

function sendDesktopInfoChanged(): void {
  const info = getCurrentDesktopInfo();
  if (info === null) {
    return;
  }
  for (const browserWindow of BrowserWindow.getAllWindows()) {
    if (applicationWindowWebContentsIds.has(browserWindow.webContents.id)) {
      sendToApplicationRenderer(
        browserWindow,
        BB_DESKTOP_INFO_CHANGED_CHANNEL,
        info,
      );
    } else {
      browserWindow.webContents.send(BB_DESKTOP_INFO_CHANGED_CHANNEL, info);
    }
  }
}

function getDesktopWindowState(
  browserWindow: Pick<DesktopBrowserWindow, "isFullScreen"> | null,
): BbDesktopWindowState {
  return {
    isFullScreen: browserWindow?.isFullScreen() ?? false,
  };
}

function getSenderDesktopWindowState(
  event: IpcMainInvokeEvent,
): BbDesktopWindowState {
  return getDesktopWindowState(resolveApplicationWindow(event.sender));
}

function sendDesktopWindowStateChanged(
  browserWindow: DesktopBrowserWindow,
): void {
  sendToApplicationRenderer(
    browserWindow as BrowserWindow,
    BB_DESKTOP_WINDOW_STATE_CHANGED_CHANNEL,
    getDesktopWindowState(browserWindow),
  );
}

const desktopLogger = createDesktopLogger({ logDir: formatLogDirectory() });

function resolveDataDirFromEnv(args: ResolveDataDirFromEnvArgs): string {
  const rawDataDir = args.env.BB_DATA_DIR?.trim();
  if (rawDataDir === undefined || rawDataDir.length === 0) {
    return join(args.homeDir, ".bb");
  }
  if (rawDataDir === "~") {
    return args.homeDir;
  }
  if (rawDataDir.startsWith("~/")) {
    return resolve(args.homeDir, rawDataDir.slice(2));
  }
  return resolve(rawDataDir);
}

function formatLogDirectory(): string {
  return join(
    resolveDataDirFromEnv({
      env: process.env,
      homeDir: homedir(),
    }),
    "logs",
  );
}

function formatExitResult(result: BbAppProcessExit): string {
  if (result.code !== null) {
    return `exit code ${result.code}`;
  }
  return result.signal === null
    ? "without an exit code"
    : `signal ${result.signal}`;
}

function createDesktopPathContext(): DesktopPathContext {
  return {
    appPath: app.getAppPath(),
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
  };
}

const pendingCloseWindowRequests = new Map<number, NodeJS.Timeout>();

function requestRendererWindowClose(browserWindow: BrowserWindow): void {
  const webContentsId = browserWindow.webContents.id;
  const pending = pendingCloseWindowRequests.get(webContentsId);
  if (pending !== undefined) {
    clearTimeout(pending);
  }
  pendingCloseWindowRequests.set(
    webContentsId,
    setTimeout(() => {
      pendingCloseWindowRequests.delete(webContentsId);
      if (!browserWindow.isDestroyed()) {
        browserWindow.close();
      }
    }, CLOSE_WINDOW_REQUEST_TIMEOUT_MS),
  );
  sendToApplicationRenderer(
    browserWindow,
    BB_DESKTOP_CLOSE_WINDOW_REQUEST_CHANNEL,
    null,
  );
}

function closeFocusedDetachedDevTools(): void {
  for (const browserWindow of BrowserWindow.getAllWindows()) {
    if (browserWindow.webContents.isDevToolsFocused()) {
      browserWindow.webContents.closeDevTools();
      return;
    }
  }
}

function getFocusedApplicationWindow(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow();
  if (
    focused !== null &&
    !focused.isDestroyed() &&
    applicationWindowWebContentsIds.has(focused.webContents.id)
  ) {
    return focused;
  }
  for (const browserWindow of BrowserWindow.getAllWindows()) {
    if (
      !browserWindow.isDestroyed() &&
      applicationWindowWebContentsIds.has(browserWindow.webContents.id)
    ) {
      return browserWindow;
    }
  }
  return null;
}

function listMenuConnectServers(): ConnectServerRef[] {
  const servers: ConnectServerRef[] = connectAccountServers.map((server) => ({
    handle: server.handle,
    name: server.name,
    url: server.url,
  }));
  const selected = serverTargetStore?.getConnectServer() ?? null;
  if (
    selected !== null &&
    !servers.some((server) => server.handle === selected.handle)
  ) {
    servers.push(selected);
  }
  return servers;
}

function listServerChoices() {
  return buildDesktopServerChoices(
    serverTargetStore,
    listMenuConnectServers(),
    builtinServerUrl,
  );
}

function getServerList(): BbDesktopServerList {
  return {
    servers: listServerChoices(),
    connectServersSkipReason: connectServerSyncSkipReason,
  };
}

function buildMenuServerItems(connectServers: ConnectServerRef[]) {
  return buildDesktopServerChoices(
    serverTargetStore,
    connectServers,
    builtinServerUrl,
  ).map(({ active, id, name }) => ({ checked: active, id, name }));
}

function buildServerMenuArgs(): ServerMenuArgs {
  const connectServers = listMenuConnectServers();
  return {
    isMac: process.platform === "darwin",
    showBuiltinServer: serverTargetStore?.getShowBuiltinServer() ?? true,
    toggleBuiltinServer() {
      if (serverTargetStore === null) return;
      void serverTargetStore
        .setShowBuiltinServer(!serverTargetStore.getShowBuiltinServer())
        .then(refreshApplicationMenu)
        .catch((error: unknown) => {
          desktopLogger.warn(
            `[desktop] could not save server visibility: ${error instanceof Error ? error.message : String(error)}`,
          );
          refreshApplicationMenu();
        });
    },
    addServer() {
      void openSetServerUrlDialog(true);
    },
    connectServersSkipReason: connectServerSyncSkipReason,
    selectServer(serverId) {
      void setActiveServerTarget(serverId);
    },
    servers: buildMenuServerItems(connectServers),
    setServerUrl() {
      void openSetServerUrlDialog();
    },
    signInToConnect() {
      openConnectSignIn(getFocusedApplicationWindow());
    },
  };
}

function popupServerMenu(browserWindow: BrowserWindow | null): void {
  connectServerSync?.onListRequested();
  Menu.buildFromTemplate(createServerMenuItems(buildServerMenuArgs())).popup(
    browserWindow === null ? {} : { window: browserWindow },
  );
}

function refreshApplicationMenu(): void {
  const serverList = getServerList();
  for (const browserWindow of BrowserWindow.getAllWindows()) {
    if (applicationWindowWebContentsIds.has(browserWindow.webContents.id)) {
      sendToApplicationRenderer(
        browserWindow,
        BB_DESKTOP_SERVER_CHOICES_CHANGED_CHANNEL,
        serverList,
      );
    }
  }
  installApplicationMenu({
    ...buildServerMenuArgs(),
    accelerators: currentApplicationMenuAccelerators,
    isMac: process.platform === "darwin",
    createNewWindow() {
      void createApplicationWindow({
        initialUrl: currentWindowUrl,
        stateKey: null,
      });
    },
    openAbout() {
      void showAboutDialog();
    },
    openNewTab() {
      const browserWindow = getFocusedApplicationWindow();
      if (browserWindow !== null) {
        sendToApplicationRenderer(
          browserWindow,
          BB_DESKTOP_OPEN_NEW_TAB_CHANNEL,
          null,
        );
        sendToApplicationRenderer(
          browserWindow,
          BB_DESKTOP_APP_COMMAND_CHANNEL,
          "panel.newTab",
        );
      }
    },
    openNewThread() {
      const browserWindow = getFocusedApplicationWindow();
      if (browserWindow !== null) {
        sendToApplicationRenderer(
          browserWindow,
          BB_DESKTOP_APP_COMMAND_CHANNEL,
          "thread.new",
        );
      }
    },
    reopenClosedTab() {
      const browserWindow = getFocusedApplicationWindow();
      if (browserWindow !== null) {
        sendToApplicationRenderer(
          browserWindow,
          BB_DESKTOP_APP_COMMAND_CHANNEL,
          "panel.reopenClosedTab",
        );
      }
    },
    openSettings() {
      const browserWindow = getFocusedApplicationWindow();
      if (browserWindow !== null) {
        sendToApplicationRenderer(
          browserWindow,
          BB_DESKTOP_APP_COMMAND_CHANNEL,
          "settings.open",
        );
      }
    },
    zoomFocusedPage(command) {
      zoomWebContents(electronWebContents.getFocusedWebContents(), command);
    },
    reloadWindow(browserWindow, ignoreCache) {
      if (!(browserWindow instanceof BrowserWindow)) {
        return;
      }
      reloadApplicationWindow(browserWindow, ignoreCache);
    },
    closeWindowOrSideTab(browserWindow) {
      if (browserWindow === undefined) {
        closeFocusedDetachedDevTools();
        return;
      }
      if (
        !(browserWindow instanceof BrowserWindow) ||
        browserWindow === logViewerWindow
      ) {
        browserWindow.close();
        return;
      }
      requestRendererWindowClose(browserWindow);
    },
    openLocalLogs() {
      void openLocalLogs();
    },
    onServerMenuWillShow() {
      connectServerSync?.onListRequested();
    },
  });
}

function setCurrentRuntime(runtime: DesktopRuntime | null): void {
  currentRuntime = runtime;
  if (runtime === null) {
    stopSystemConfigSync();
  } else {
    connectServerSync?.onRuntimeReady();
  }
  refreshApplicationMenu();
  sendDesktopInfoChanged();
}

function formatApiUrl(serverUrl: string): string {
  const url = new URL(serverUrl);
  url.pathname = "/api/v1/system/config";
  url.search = "";
  url.hash = "";
  return url.toString();
}

function formatRealtimeUrl(serverUrl: string): string {
  const url = new URL(serverUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws";
  url.search = "";
  url.hash = "";
  return url.toString();
}

function currentLocalServerUrl(): string {
  return currentRuntime?.serverUrl ?? builtinServerUrl;
}

function readBuiltinLocalAuthorization(): string | null {
  return readLocalServerAuthorization(builtinDataDir);
}

const localServerFetch = createLocalServerFetch({
  fetchImpl: (input, init) => fetch(input, init),
  readAuthorization: readBuiltinLocalAuthorization,
  serverUrl: currentLocalServerUrl,
});

function desktopClientLabel(): string {
  const name = hostname()
    .replace(/\.local$/u, "")
    .trim();
  return `bb desktop on ${name.length > 0 ? name : "this computer"}`;
}

async function fetchSystemConfig(args: SystemConfigRequestArgs) {
  const response = await args.fetchImpl(formatApiUrl(args.serverUrl));
  if (!response.ok) {
    throw new Error(
      `System config request failed with HTTP ${response.status}`,
    );
  }
  const payload: unknown = await response.json();
  return parseDesktopSystemConfig(payload);
}

function createSystemConfigSync(serverUrl: string): SystemConfigSync {
  const realtimeUrl = formatRealtimeUrl(serverUrl);
  const subscribeMessage: ClientMessage = {
    type: "subscribe",
    target: { kind: "system" },
  };
  let reconnectTimer: NodeJS.Timeout | null = null;
  let socket: NodeWebSocket | null = null;
  let stopped = false;

  function clearReconnectTimer(): void {
    if (reconnectTimer === null) {
      return;
    }
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  function scheduleReconnect(): void {
    if (stopped || reconnectTimer !== null) {
      return;
    }
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, 1_000);
  }

  function handleMessage(data: string): void {
    try {
      const parsed = serverMessageLenientSchema.safeParse(JSON.parse(data));
      if (!parsed.success) {
        return;
      }
      if (
        parsed.data.entity === "system" &&
        parsed.data.changes.includes("config-changed")
      ) {
        void refreshSystemConfig({ fetchImpl: localServerFetch, serverUrl });
      }
    } catch {
      return;
    }
  }

  function connect(): void {
    if (stopped) {
      return;
    }
    const authorization = readBuiltinLocalAuthorization();
    const current = new NodeWebSocket(realtimeUrl, {
      headers: authorization === null ? {} : { authorization },
    });
    socket = current;
    current.on("open", () => {
      current.send(JSON.stringify(subscribeMessage));
      void refreshSystemConfig({ fetchImpl: localServerFetch, serverUrl });
    });
    current.on("message", (data) => {
      handleMessage(data.toString());
    });
    current.on("close", scheduleReconnect);
    current.on("error", () => {
      current.close();
    });
  }

  connect();

  return {
    stop(): void {
      stopped = true;
      clearReconnectTimer();
      socket?.close();
      socket = null;
    },
  };
}

async function refreshSystemConfig(
  args: SystemConfigRequestArgs,
): Promise<void> {
  const token = systemConfigRefreshToken + 1;
  systemConfigRefreshToken = token;
  try {
    const config = await fetchSystemConfig(args);
    if (token !== systemConfigRefreshToken) {
      return;
    }
    currentAppKeybindings = config.keybindings;
    currentApplicationMenuAccelerators = resolveApplicationMenuAccelerators(
      currentAppKeybindings,
      process.platform,
    );
    refreshApplicationMenu();
  } catch (error) {
    if (token !== systemConfigRefreshToken) {
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    desktopLogger.warn(`Could not refresh system config: ${message}`);
  }
}

function createRemoteSystemConfigSync(serverUrl: string): SystemConfigSync {
  function refresh(): void {
    void refreshSystemConfig({
      fetchImpl: (input, init) =>
        net.fetch(input as string | Request, {
          ...init,
          credentials: "include",
        }),
      serverUrl,
    });
  }

  const timer = setInterval(refresh, REMOTE_SYSTEM_CONFIG_POLL_INTERVAL_MS);
  timer.unref();
  refreshRemoteSystemConfig = refresh;
  refresh();

  return {
    stop(): void {
      clearInterval(timer);
      refreshRemoteSystemConfig = null;
    },
  };
}

function stopSystemConfigSync(): void {
  systemConfigSync?.stop();
  systemConfigSync = null;
}

function startSystemConfigSync(serverUrl: string): void {
  systemConfigSync?.stop();
  systemConfigSync = createSystemConfigSync(serverUrl);
  void refreshSystemConfig({ fetchImpl: localServerFetch, serverUrl });
}

function startRemoteSystemConfigSync(serverUrl: string): void {
  systemConfigSync?.stop();
  systemConfigSync = createRemoteSystemConfigSync(serverUrl);
}

function registerApplicationWindow(browserWindow: DesktopBrowserWindow): void {
  const webContentsId = browserWindow.webContents.id;
  applicationWindowWebContentsIds.add(webContentsId);
  const nativeWindow = BrowserWindow.fromId(browserWindow.id);
  if (nativeWindow !== null) {
    desktopBrowserBroker?.registerWindow(nativeWindow);
    nativeWindow.webContents.on(
      "did-start-navigation",
      (_event, _url, isInPlace, isMainFrame) => {
        if (isMainFrame && !isInPlace) {
          splitNavigationEnabledWebContentsIds.delete(webContentsId);
          splitNavigationCommandsByWebContentsId.delete(webContentsId);
          desktopFindViewManager?.close(nativeWindow);
        }
      },
    );
    const layoutFindView = () => {
      desktopFindViewManager?.layout(nativeWindow);
    };
    nativeWindow.on("resize", layoutFindView);
    nativeWindow.on("enter-full-screen", layoutFindView);
    nativeWindow.on("leave-full-screen", layoutFindView);
  }
  registerApplicationRendererReloadShortcut(
    (browserWindow as BrowserWindow).webContents,
  );
  registerDesktopContextMenu({ webContents: browserWindow.webContents });
  browserWindow.on("enter-full-screen", () => {
    sendDesktopWindowStateChanged(browserWindow);
  });
  browserWindow.on("leave-full-screen", () => {
    sendDesktopWindowStateChanged(browserWindow);
  });
  browserWindow.on("closed", () => {
    desktopFindViewManager?.releaseWindow(webContentsId);
    desktopBrowserBroker?.releaseWindow(webContentsId);
    applicationWindowWebContentsIds.delete(webContentsId);
    splitNavigationEnabledWebContentsIds.delete(webContentsId);
    splitNavigationCommandsByWebContentsId.delete(webContentsId);
  });
}

async function ensureBuiltinRuntimeAttached(): Promise<boolean> {
  if (localServerMove !== null) {
    return false;
  }
  if (currentRuntime !== null) {
    return true;
  }
  if (desktopBridgePath === null || desktopUserDataPath === null) {
    return false;
  }

  const existingProbe = await probeBbServer({
    fetchImpl: localServerFetch,
    serverUrl: builtinServerUrl,
    timeoutMs: ATTACH_PROBE_TIMEOUT_MS,
  });

  if (existingProbe.kind === "compatible") {
    setCurrentRuntime({
      bbProcess: null,
      ownership: "attached",
      serverUrl: existingProbe.serverUrl,
      userDataPath: null,
    });
    return true;
  }

  if (existingProbe.kind === "incompatible") {
    return false;
  }

  const serviceProbe = await waitForBuiltinServerService({
    serverUrl: builtinServerUrl,
    start: true,
  });
  if (serviceProbe !== null) {
    attachToServer(serviceProbe.serverUrl);
    return true;
  }

  const runtime = await startOwnedRuntime({
    bridgePath: desktopBridgePath,
    serverUrl: builtinServerUrl,
    userDataPath: desktopUserDataPath,
  });
  return runtime !== null;
}

async function authenticateConnectTarget(
  remoteServerUrl: string,
  targetHandle: string,
  isCurrent: () => boolean,
): Promise<ConnectDesktopSessionResult> {
  const cookieStores = [
    session.defaultSession.cookies,
    session.fromPartition(BB_BROWSER_PARTITION).cookies,
  ] as const;
  let cachedFailure: ConnectDesktopSessionResult | null = null;
  if (cachedConnectCredential !== null) {
    const cachedResult = await installConnectDesktopSession({
      cookieStores,
      mintCookie: createCredentialCookieSource({
        credential: cachedConnectCredential,
      }),
      remoteServerUrl,
    });
    if (cachedResult.ok) {
      return cachedResult;
    }
    if (cachedResult.code === "unauthorized") {
      desktopLogger.info(
        "[desktop] bb Connect refused the cached machine credential — dropping it",
      );
      await clearCachedConnectCredential();
    } else if (cachedResult.code === "network") {
      return cachedResult;
    }
    cachedFailure = cachedResult;
  }

  if (!isCurrent()) {
    return (
      cachedFailure ?? {
        code: "network",
        detail: "the app no longer targets this server",
        ok: false,
      }
    );
  }
  const movedCredential = await readLocalServerMoveCredential(remoteServerUrl);
  if (movedCredential !== null) {
    const movedResult = await installConnectDesktopSession({
      cookieStores,
      mintCookie: createCredentialCookieSource({
        credential: movedCredential,
      }),
      remoteServerUrl,
    });
    if (movedResult.ok || movedResult.code !== "unauthorized") {
      return movedResult;
    }
    cachedFailure = movedResult;
  }
  const accountCookie = await readConnectAccountCookie(
    deriveConnectBaseUrl(remoteServerUrl),
  );
  if (accountCookie !== null) {
    const accountResult = await installConnectDesktopSession({
      cookieStores,
      mintCookie: createAccountCookieSource({
        accountCookie,
        remoteServerUrl,
        targetHandle,
      }),
      remoteServerUrl,
    });
    if (accountResult.ok || accountResult.code !== "unauthorized") {
      return accountResult;
    }
    cachedFailure = accountResult;
  }
  if (movedCredential !== null) {
    return (
      cachedFailure ?? {
        code: "unauthorized",
        detail: "bb Connect rejected this app",
        ok: false,
      }
    );
  }
  const localRuntimeReady = await ensureBuiltinRuntimeAttached();
  if (!localRuntimeReady || currentRuntime === null) {
    return (
      cachedFailure ?? {
        code: "network",
        detail:
          "the local bb server is unavailable, and this app has no stored bb Connect credential",
        ok: false,
      }
    );
  }
  const localResult = await installConnectDesktopSession({
    cookieStores,
    mintCookie: createLocalServerCookieSource({
      fetchImpl: localServerFetch,
      localServerUrl: currentRuntime.serverUrl,
    }),
    remoteServerUrl,
  });
  if (localResult.ok) {
    ensureDesktopMachineEnrolled();
  }
  return localResult;
}

function connectAccountCookieName(accountUrl: string): string {
  return new URL(accountUrl).protocol === "http:"
    ? "better-auth.session_token"
    : "__Secure-better-auth.session_token";
}

async function readConnectAccountCookie(
  accountUrl: string,
): Promise<{ name: string; value: string } | null> {
  const name = connectAccountCookieName(accountUrl);
  const cookies = await session.defaultSession.cookies.get({
    name,
    url: accountUrl,
  });
  const cookie = cookies.find((candidate) => candidate.name === name);
  return cookie === undefined ? null : { name, value: cookie.value };
}

function resolveConnectAccountUrl(): string {
  const target = serverTargetStore?.getTarget();
  const serverUrl =
    target?.kind === "connect"
      ? target.server.url
      : (listMenuConnectServers()[0]?.url ??
        cachedConnectCredential?.serverUrl ??
        null);
  if (serverUrl !== null) {
    return deriveConnectBaseUrl(serverUrl);
  }
  try {
    return resolveDefaultConnectBaseUrl(process.env);
  } catch (error) {
    desktopLogger.warn(
      `[desktop] using ${DEFAULT_CONNECT_BASE_URL} for bb Connect: ${error instanceof Error ? error.message : String(error)}`,
    );
    return DEFAULT_CONNECT_BASE_URL;
  }
}

async function readConnectAccountSession(): Promise<ConnectAccountSession | null> {
  const serverUrls = listMenuConnectServers().map(
    (server) => new URL(server.url).origin,
  );
  if (serverUrls.length === 0) {
    serverUrls.push(
      serverUrlForHandle(
        resolveConnectAccountUrl(),
        CONNECT_ACCOUNT_API_HANDLE,
      ),
    );
  }
  for (const serverUrl of serverUrls) {
    const cookie = await readConnectAccountCookie(
      deriveConnectBaseUrl(serverUrl),
    );
    if (cookie !== null) {
      return { serverUrl, cookie };
    }
  }
  return null;
}

async function adoptSavedConnectServers(): Promise<void> {
  if (serverTargetStore === null) {
    return;
  }
  const switched = await serverTargetStore.adoptConnectServers(
    listMenuConnectServers(),
  );
  if (switched) {
    await applyServerTarget();
    return;
  }
  refreshApplicationMenu();
}

async function clearCachedConnectCredential(): Promise<void> {
  cachedConnectCredential = null;
  await connectCredentialCache?.clear();
}

async function readLocalServerMoveCredential(
  remoteServerUrl: string,
): Promise<ConnectCredential | null> {
  if (localServerMove === null || builtinDataDir === null) {
    return null;
  }
  return readServerMovedConnectCredential({
    dataDir: builtinDataDir,
    logWarning: (message) => {
      desktopLogger.warn(message);
    },
    move: localServerMove,
    remoteServerUrl,
  });
}

function showServerMovedNotice(notice: ServerMovedNotice): void {
  const options: MessageBoxOptions = {
    buttons: ["OK"],
    detail: notice.detail,
    message: notice.message,
    type: "info",
  };
  const parentWindow = getFocusedApplicationWindow();
  const shown =
    parentWindow === null
      ? dialog.showMessageBox(options)
      : dialog.showMessageBox(parentWindow, options);
  shown.catch((error: unknown) => {
    desktopLogger.warn(
      `[desktop] could not show the server move notice: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
}

async function activateLocalServerMove(move: DesktopServerMove): Promise<void> {
  if (
    serverTargetStore === null ||
    serverMoveNoticeStore === null ||
    machineServiceNoticeStore === null ||
    desktopBridgePath === null ||
    desktopUserDataPath === null ||
    builtinDataDir === null
  ) {
    return;
  }
  const bridgePath = desktopBridgePath;
  const userDataPath = desktopUserDataPath;
  localServerMove = move;
  stopServerMovedWatcher();
  desktopLogger.info(
    `[desktop] this computer's bb server moved to ${move.toHostName}; the app now opens that server and runs this computer as a regular machine`,
  );
  await applyServerMove({
    move,
    noticeStore: serverMoveNoticeStore,
    showNotice: showServerMovedNotice,
    targetStore: serverTargetStore,
  });
  refreshApplicationMenu();
  connectMovedMachine({
    bridgePath,
    dataDir: builtinDataDir,
    move,
    noticeStore: machineServiceNoticeStore,
    userDataPath,
  });
}

function connectMovedMachine(args: {
  bridgePath: string;
  dataDir: string;
  move: DesktopServerMove;
  noticeStore: ServerMoveNoticeStore;
  userDataPath: string;
}): void {
  if (movedMachineConnection !== null) {
    return;
  }
  const logPath = join(
    args.dataDir,
    "logs",
    MACHINE_SERVICE_INSTALL_LOG_FILE_NAME,
  );
  movedMachineConnection = (async () => {
    await keepMovedMachineConnected({
      findService: () =>
        findMachineServiceFile({
          dataDir: args.dataDir,
          homeDir: homedir(),
          platform: process.platform,
        }),
      install: () =>
        runMachineInstaller({
          dataDir: args.dataDir,
          env: process.env,
          installerPath: resolveDesktopMachineInstallerPath(args.bridgePath),
          logPath,
        }),
      logInfo: (message) => {
        desktopLogger.info(message);
      },
      logPath,
      move: args.move,
      noticeStore: args.noticeStore,
      showNotice: showServerMovedNotice,
      stopLocalRuntime: stopOwnedRuntime,
    });
    if (quitting) {
      return;
    }
    await ensureServerMovedRuntime({
      hasLocalRuntime: () => currentRuntime !== null,
      async isLocalAddressFree() {
        const probe = await probeBbServer({
          fetchImpl: localServerFetch,
          serverUrl: builtinServerUrl,
          timeoutMs: ATTACH_PROBE_TIMEOUT_MS,
        });
        return probe.kind === "unavailable";
      },
      localServerUrl: builtinServerUrl,
      logInfo: (message) => {
        desktopLogger.info(message);
      },
      async startLocalRuntime() {
        reportOwnedRuntimeExit(
          await spawnOwnedRuntime({
            bridgePath: args.bridgePath,
            serverUrl: builtinServerUrl,
            userDataPath: args.userDataPath,
          }),
        );
      },
    });
    refreshApplicationMenu();
  })()
    .catch((error: unknown) => {
      desktopLogger.warn(
        `[desktop] could not keep this computer connected as a machine: ${error instanceof Error ? error.message : String(error)}`,
      );
    })
    .finally(() => {
      movedMachineConnection = null;
    });
}

async function confirmLocalServerMove(
  move: DesktopServerMove,
  timeoutMs: number,
  isCancelled: () => boolean,
): Promise<boolean> {
  const dataDir = builtinDataDir;
  if (dataDir === null) {
    return false;
  }
  const result = await waitForCommittedServerMove({
    dataDir,
    async hasLiveLocalLauncher() {
      return (
        currentRuntime?.ownership === "spawned" ||
        (await hasLiveBbAppLauncher({ dataDir }))
      );
    },
    intervalMs: SERVER_MOVE_COMMIT_INTERVAL_MS,
    isCancelled: () => quitting || isCancelled(),
    logWarning: (message) => {
      desktopLogger.warn(message);
    },
    move,
    probeLocalServer: () =>
      probeLocalServerMove({
        serverUrl: builtinServerUrl,
        timeoutMs: ATTACH_PROBE_TIMEOUT_MS,
      }),
    timeoutMs,
  });
  if (result === "withdrawn") {
    desktopLogger.info(
      `[desktop] server move ${move.moveId} was withdrawn before it finished; staying on ${BUILTIN_SERVER_NAME}`,
    );
  } else if (result === "timed-out" && timeoutMs > 0) {
    desktopLogger.warn(
      `[desktop] server move ${move.moveId} is locked, but ${builtinServerUrl} did not report server_moved within ${timeoutMs}ms; staying on ${BUILTIN_SERVER_NAME}`,
    );
  }
  return result === "committed";
}

async function readCommittedLocalServerMove(): Promise<DesktopServerMove | null> {
  if (builtinDataDir === null) {
    return null;
  }
  const move = await readServerMovedLock({
    dataDir: builtinDataDir,
    logWarning: (message) => {
      desktopLogger.warn(message);
    },
  });
  if (move === null || !(await confirmLocalServerMove(move, 0, () => false))) {
    return null;
  }
  return move;
}

async function activateLocalServerMoveIfLocked(): Promise<void> {
  const move = await readCommittedLocalServerMove();
  if (move === null) {
    localServerMove = null;
    return;
  }
  await activateLocalServerMove(move);
}

function startServerMovedWatcher(): void {
  if (
    serverMovedWatcher !== null ||
    localServerMove !== null ||
    builtinDataDir === null
  ) {
    return;
  }
  serverMovedWatcher = createServerMovedWatcher({
    confirmMove: (move, isCancelled) =>
      confirmLocalServerMove(move, SERVER_MOVE_COMMIT_TIMEOUT_MS, isCancelled),
    dataDir: builtinDataDir,
    debounceMs: SERVER_MOVED_WATCH_DEBOUNCE_MS,
    logWarning: (message) => {
      desktopLogger.warn(message);
    },
    onMove(move) {
      void handleWatchedServerMove(move);
    },
    pollIntervalMs: SERVER_MOVED_POLL_INTERVAL_MS,
  });
  serverMovedWatcher.start();
}

function stopServerMovedWatcher(): void {
  serverMovedWatcher?.stop();
  serverMovedWatcher = null;
}

async function handleWatchedServerMove(move: DesktopServerMove): Promise<void> {
  if (
    localServerMove !== null ||
    serverTargetStore?.getTarget().kind !== "builtin"
  ) {
    stopServerMovedWatcher();
    return;
  }
  try {
    await activateLocalServerMove(move);
  } catch (error) {
    desktopLogger.warn(
      `[desktop] could not switch to the moved bb server: ${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }
  const generation = serverTargetGeneration;
  if (move.target.kind === "custom") {
    await waitForServerMoveDestination({
      fetchImpl: (input, init) => net.fetch(input, init),
      intervalMs: SERVER_MOVE_DESTINATION_INTERVAL_MS,
      isCancelled: () => quitting || serverTargetGeneration !== generation,
      moveId: move.moveId,
      serverUrl: move.target.url,
      timeoutMs: SERVER_MOVE_DESTINATION_TIMEOUT_MS,
    });
  }
  if (quitting || serverTargetGeneration !== generation) {
    return;
  }
  await applyServerTarget();
  connectServerSync?.syncNow().catch(() => {});
}

function ensureDesktopMachineEnrolled(): void {
  const cache = connectCredentialCache;
  const localServerUrl = currentRuntime?.serverUrl;
  if (
    cache === null ||
    cachedConnectCredential !== null ||
    enrollingDesktopMachine !== null ||
    localServerUrl === undefined
  ) {
    return;
  }
  if (!cache.canPersist()) {
    desktopLogger.info(
      "[desktop] no OS keychain available — keeping the local bb server for bb Connect sessions",
    );
    return;
  }
  enrollingDesktopMachine = (async () => {
    const result = await enrollDesktopMachine({
      fetchImpl: localServerFetch,
      localServerUrl,
    });
    if (!result.ok) {
      desktopLogger.info(
        `[desktop] could not enroll this app with bb Connect (${result.code}): ${result.detail}`,
      );
      return;
    }
    cachedConnectCredential = result.credential;
    await cache.write(result.credential);
    desktopLogger.info("[desktop] enrolled this app as a bb Connect machine");
  })().finally(() => {
    enrollingDesktopMachine = null;
  });
}

async function runStartupAction(
  action: StartupActionId,
  browserWindow: BrowserWindow | null,
): Promise<void> {
  if (action === "choose-server") {
    popupServerMenu(browserWindow);
    return;
  }
  if (action === "reconnect-connect") {
    openConnectSignIn(browserWindow);
    return;
  }
  if (startupActionPending) {
    return;
  }
  startupActionPending = true;
  try {
    startupErrorPage = null;
    await loadLoadingView();
    if (
      action === "open-moved-server" &&
      localServerMove !== null &&
      serverTargetStore !== null
    ) {
      await openServerMoveTarget({
        move: localServerMove,
        targetStore: serverTargetStore,
      });
    }
    await applyServerTarget();
  } catch (error) {
    await loadStartupError({
      actions: [],
      details: error instanceof Error ? error.message : String(error),
      logs: "",
      title: "Could not open bb",
    });
  } finally {
    startupActionPending = false;
  }
}

function openConnectSignIn(parentWindow: BrowserWindow | null): void {
  if (connectSignInWindow !== null && !connectSignInWindow.isDestroyed()) {
    connectSignInWindow.focus();
    return;
  }
  const target = serverTargetStore?.getTarget();
  const targetUrl = target?.kind === "connect" ? target.server.url : null;
  const accountUrl = resolveConnectAccountUrl();
  const accountHost = new URL(accountUrl).hostname;
  const cookieName = connectAccountCookieName(accountUrl);
  const signInUrl = new URL("/dashboard", accountUrl);
  if (targetUrl !== null) {
    signInUrl.searchParams.set("returnTo", targetUrl);
  }
  const signInWindow = new BrowserWindow({
    height: 720,
    parent: parentWindow ?? undefined,
    title:
      targetUrl === null ? "Sign in to bb Connect" : "Reconnect bb Connect",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
    width: 520,
  });
  connectSignInWindow = signInWindow;
  let completed = false;
  const onCookieChanged = (
    _event: Electron.Event,
    cookie: Electron.Cookie,
    _cause: string,
    removed: boolean,
  ): void => {
    if (
      completed ||
      removed ||
      cookie.name !== cookieName ||
      (cookie.domain ?? "").replace(/^\./u, "") !== accountHost
    )
      return;
    completed = true;
    session.defaultSession.cookies.removeListener("changed", onCookieChanged);
    if (!signInWindow.isDestroyed()) signInWindow.close();
    connectServerSync?.syncNow().catch(() => {});
    const currentTarget = serverTargetStore?.getTarget();
    if (
      targetUrl !== null &&
      currentTarget?.kind === "connect" &&
      currentTarget.server.url === targetUrl
    ) {
      void applyServerTarget();
    }
  };
  session.defaultSession.cookies.on("changed", onCookieChanged);
  signInWindow.on("closed", () => {
    session.defaultSession.cookies.removeListener("changed", onCookieChanged);
    if (connectSignInWindow === signInWindow) connectSignInWindow = null;
  });
  void session.defaultSession.cookies
    .remove(accountUrl, cookieName)
    .catch((error: unknown) => {
      desktopLogger.warn(
        `[desktop] could not clear bb Connect sign-in: ${error instanceof Error ? error.message : String(error)}`,
      );
    })
    .then(async () => {
      if (!signInWindow.isDestroyed()) {
        await signInWindow.loadURL(signInUrl.toString());
      }
    })
    .catch((error: unknown) => {
      desktopLogger.warn(
        `[desktop] could not open bb Connect sign-in: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (!signInWindow.isDestroyed()) signInWindow.close();
    });
}

async function selectBuiltinServer(): Promise<void> {
  if (serverTargetStore === null) {
    return;
  }
  const move = await readCommittedLocalServerMove();
  if (move !== null) {
    localServerMove = move;
    await loadServerMovedView(move);
    refreshApplicationMenu();
    return;
  }
  const switched = await serverTargetStore.setTarget("builtin");
  if (!switched) {
    refreshApplicationMenu();
    return;
  }
  await applyServerTarget();
}

async function loadServerMovedView(move: DesktopServerMove): Promise<void> {
  await loadActionView({
    actions: [
      { id: "open-moved-server", label: `Open ${move.toHostName}` },
      { id: "choose-server", label: "Choose server…" },
    ],
    details: move.oldCopyKept
      ? "The old copy on this computer is locked after the move."
      : "The old copy on this computer was deleted.",
    logs: "",
    title: `bb moved to ${move.toHostName}`,
  });
}

async function applyServerTarget(): Promise<void> {
  startupErrorPage = null;
  if (serverTargetStore === null) {
    return;
  }
  connectSessionRenewal?.stop();
  stopDeviceSessionKeeper();
  serverTargetGeneration += 1;
  const generation = serverTargetGeneration;
  const isCurrent = (): boolean => serverTargetGeneration === generation;
  desktopBrowserBrokerClient?.suspend();
  for (const window of BrowserWindow.getAllWindows()) {
    if (applicationWindowWebContentsIds.has(window.webContents.id))
      desktopBrowserViewManager?.prepareWindowReload(window);
  }
  await loadLoadingView();
  if (!isCurrent()) return;
  if (serverTargetStore.getTarget().kind === "builtin") {
    await activateLocalServerMoveIfLocked();
    if (!isCurrent()) {
      return;
    }
  }
  const target = serverTargetStore.getTarget();
  desktopBrowserBrokerClient?.reconnect();

  if (target.kind === "builtin") {
    startServerMovedWatcher();
    const attached = await ensureBuiltinRuntimeAttached();
    if (!isCurrent()) {
      return;
    }
    if (!attached) {
      await loadStartupError({
        actions: [
          { id: "retry", label: "Try again" },
          { id: "choose-server", label: "Choose server…" },
        ],
        details:
          `Could not connect to the local bb server on ${process.platform === "darwin" ? "this Mac" : "this computer"}. ` +
          "Check that the port is free or that a compatible bb server is running.",
        logs: "",
        title: "Could not connect to bb server",
      });
      refreshApplicationMenu();
      return;
    }
    const localServerUrl = currentRuntime?.serverUrl ?? builtinServerUrl;
    startSystemConfigSync(localServerUrl);
    await loadBbApp(
      resolveDesktopWindowUrl({
        env: process.env,
        serverUrl: localServerUrl,
      }),
    );
  } else if (target.kind === "connect") {
    stopServerMovedWatcher();
    const result = await authenticateConnectTarget(
      target.server.url,
      target.server.handle,
      isCurrent,
    );
    if (!isCurrent()) {
      return;
    }
    if (!result.ok) {
      desktopLogger.warn(
        `[desktop] Connect authentication failed (${result.code}): ${result.detail}`,
      );
      const unauthorized = result.code === "unauthorized";
      await loadStartupError({
        actions: [
          ...(unauthorized
            ? [
                {
                  id: "reconnect-connect" as const,
                  label: "Reconnect",
                },
              ]
            : [{ id: "retry" as const, label: "Try again" }]),
          { id: "choose-server", label: "Choose server…" },
        ],
        details: unauthorized
          ? "The desktop app could not establish a session for this Connect server. " +
            (result.detail === "this account does not own the selected server"
              ? `(unauthorized: This account does not own ${new URL(target.server.url).host}.)`
              : "(unauthorized: The app was rejected.)")
          : "The desktop app could not establish a session for this Connect server. " +
            `(${result.code}: ${result.detail})`,
        logs: "",
        title: "Could not authenticate with bb Connect",
      });
      refreshApplicationMenu();
      return;
    }
    connectSessionRenewal?.start({
      expiresAt: result.expiresAt,
      remoteServerUrl: target.server.url,
    });
    const loaded = await loadRemoteServerTarget(target.server.url, isCurrent);
    if (!isCurrent()) {
      return;
    }
    if (!loaded) {
      connectSessionRenewal?.stop();
    }
  } else {
    stopServerMovedWatcher();
    await startDeviceSessionKeeper(target.url);
    if (!isCurrent()) {
      return;
    }
    await loadRemoteServerTarget(target.url, isCurrent);
    if (!isCurrent()) {
      return;
    }
  }
  refreshApplicationMenu();
}

function stopDeviceSessionKeeper(): void {
  deviceSessionKeeper?.stop();
  deviceSessionKeeper = null;
}

async function startDeviceSessionKeeper(serverUrl: string): Promise<void> {
  stopDeviceSessionKeeper();
  if (deviceCredentialStore === null) {
    return;
  }
  const keeper = createDeviceSessionKeeper({
    cookieJar: session.defaultSession.cookies,
    fetchImpl: (input, init) => net.fetch(input, init),
    logWarning: (message) => {
      desktopLogger.warn(message);
    },
    now: Date.now,
    onRevoked: () => {
      desktopLogger.info(
        `[desktop] the sign-in for ${new URL(serverUrl).origin} was revoked; the window will ask for a new code`,
      );
    },
    origin: serverUrl,
    schedule: (task, delayMs) => {
      const timer = setTimeout(task, delayMs);
      timer.unref();
      return () => clearTimeout(timer);
    },
    store: deviceCredentialStore,
  });
  deviceSessionKeeper = keeper;
  await keeper.refresh();
}

async function pairCurrentServer(
  code: string,
): Promise<BbDesktopPairServerResult> {
  const target = serverTargetStore?.getTarget();
  if (target?.kind !== "custom" || deviceCredentialStore === null) {
    return {
      ok: false,
      code: BB_DESKTOP_PAIR_SERVER_NOT_DEVICE_TARGET,
      message: "This window signs in like a browser.",
    };
  }
  const paired = await pairDevice({
    code,
    fetchImpl: (input, init) => net.fetch(input, init),
    label: desktopClientLabel(),
    origin: target.url,
    store: deviceCredentialStore,
  });
  if (!paired.ok) {
    return { ok: false, code: paired.code, message: paired.message };
  }
  await startDeviceSessionKeeper(target.url);
  const outcome = await deviceSessionKeeper?.refresh();
  if (outcome?.kind !== "active") {
    return {
      ok: false,
      code: "browser_session_failed",
      message:
        "Signed in, but the window could not get its session. Try again.",
    };
  }
  return { ok: true };
}

async function loadRemoteServerTarget(
  serverUrl: string,
  isCurrent: () => boolean,
): Promise<boolean> {
  const loaded = await loadRemoteServerPage({
    isCurrent,
    loadStartupError,
    loadUrl: loadWindowUrl,
    logWarning: (message) => {
      desktopLogger.warn(message);
    },
    serverUrl,
  });
  if (!loaded || !isCurrent()) {
    return loaded;
  }
  bbAppLoaded = true;
  startRemoteSystemConfigSync(serverUrl);
  return true;
}

async function setActiveServerTarget(serverId: string): Promise<void> {
  if (
    serverTargetStore === null ||
    !listServerChoices().some(
      (choice) => choice.id === serverId && !choice.active,
    )
  ) {
    return;
  }
  if (serverId.startsWith("connect:")) {
    const handle = serverId.slice("connect:".length);
    const server = listMenuConnectServers().find(
      (candidate) => candidate.handle === handle,
    );
    if (server === undefined) {
      refreshApplicationMenu();
      return;
    }
    await serverTargetStore.setConnectServer(server);
    await applyServerTarget();
    return;
  }
  if (serverId.startsWith("custom:")) {
    const url = serverTargetStore
      .getCustomServerUrls()
      .find((url) => customServerId(url) === serverId);
    if (url === undefined) {
      return;
    }
    await serverTargetStore.setCustomServerUrl(url);
    await applyServerTarget();
    return;
  }
  if (serverId === "builtin") await selectBuiltinServer();
}

async function openSetServerUrlDialog(add = false): Promise<void> {
  if (serverTargetStore === null || serverUrlDialogPreloadPath === null) {
    return;
  }
  const target = serverTargetStore.getTarget();
  if (!add && target.kind === "connect") {
    const result = await openServerUrlDialog({
      initialName: serverTargetStore.getConnectServerName(target.server.handle),
      initialUrl: target.server.url,
      mode: "rename",
      parentWindow: getFocusedApplicationWindow(),
      preloadPath: serverUrlDialogPreloadPath,
    });
    if (result.kind !== "set") {
      return;
    }
    await serverTargetStore.setConnectServerName(
      target.server.handle,
      result.name,
    );
    refreshApplicationMenu();
    return;
  }
  if (!add && target.kind !== "custom") {
    return;
  }
  const previousUrl = !add && target.kind === "custom" ? target.url : null;
  const result = await openServerUrlDialog({
    initialName:
      serverTargetStore
        .getCustomServers()
        .find((server) => server.url === previousUrl)?.name ?? null,
    initialUrl: previousUrl,
    mode: add ? "add" : "edit",
    parentWindow: getFocusedApplicationWindow(),
    preloadPath: serverUrlDialogPreloadPath,
  });
  if (result.kind === "cancelled") {
    return;
  }
  if (
    result.kind === "clear" &&
    serverTargetStore.getCustomServerUrl() === null
  ) {
    return;
  }
  if (result.kind === "set" && result.url === previousUrl) {
    await serverTargetStore.setCustomServerName(previousUrl, result.name);
    refreshApplicationMenu();
    return;
  }
  await serverTargetStore.setCustomServerUrl(
    result.kind === "set" ? result.url : null,
    {
      availableConnectServers: listMenuConnectServers(),
      ...(previousUrl === null ? {} : { replacedUrl: previousUrl }),
      ...(result.kind === "set" && !(add && result.name === null)
        ? { name: result.name }
        : {}),
    },
  );
  await serverTargetStore.adoptConnectServers(listMenuConnectServers());
  await applyServerTarget();
}

function sendLogViewerSnapshot(args: SendLogViewerSnapshotArgs): void {
  if (args.browserWindow.isDestroyed()) {
    return;
  }
  args.browserWindow.webContents.send(LOG_VIEWER_SNAPSHOT_CHANNEL, {
    lines: args.lines,
    logDir: args.logDir,
  });
}

async function handleOpenLogsFolder(): Promise<LogViewerOpenLogsFolderResult> {
  const logDir = formatLogDirectory();
  const errorMessage = await shell.openPath(logDir);
  if (errorMessage.length > 0) {
    throw new Error(errorMessage);
  }
  return { path: logDir };
}

function installLogViewerIpcHandlers(): void {
  ipcMain.handle(
    LOG_VIEWER_COPY_CHANNEL,
    (_event, request: LogViewerCopyRequest) => {
      return clipboard.writeText(
        logViewerCopyRequestSchema.parse(request).text,
      );
    },
  );
  ipcMain.handle(LOG_VIEWER_OPEN_LOGS_FOLDER_CHANNEL, () =>
    handleOpenLogsFolder(),
  );
}

async function loadLogViewerWindow(
  args: LoadLogViewerWindowArgs,
): Promise<void> {
  const browserWindow = new BrowserWindow({
    height: 720,
    minHeight: 520,
    minWidth: 840,
    show: false,
    title: "bb - Local Logs",
    titleBarStyle: "default",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: args.preloadPath,
      sandbox: true,
    },
    width: 1180,
  });
  const tailer = createLogTailer({
    logDir: args.logDir,
    onLines(lines) {
      logViewerLineBuffer?.append(lines);
    },
  });
  const lineBuffer = createLogLineBuffer({
    flushIntervalMs: LOG_VIEWER_IPC_BATCH_INTERVAL_MS,
    flushLineCount: LOG_VIEWER_IPC_BATCH_LINE_LIMIT,
    maxLines: LOG_VIEWER_VISIBLE_LINE_LIMIT,
    onFlush(lines) {
      if (logViewerWindow === null || logViewerWindow.isDestroyed()) {
        return;
      }
      logViewerWindow.webContents.send(LOG_VIEWER_APPEND_CHANNEL, {
        lines,
      });
    },
  });

  logViewerLineBuffer = lineBuffer;
  logViewerTailer = tailer;
  logViewerWindow = browserWindow;

  browserWindow.once("ready-to-show", () => {
    browserWindow.show();
  });
  browserWindow.on("closed", () => {
    if (logViewerTailer === tailer) {
      logViewerTailer = null;
      tailer.stop();
    }
    if (logViewerWindow === browserWindow) {
      logViewerWindow = null;
    }
    if (logViewerLineBuffer === lineBuffer) {
      logViewerLineBuffer = null;
    }
    lineBuffer.stop();
  });

  browserWindow.webContents.on("did-finish-load", () => {
    sendLogViewerSnapshot({
      browserWindow,
      lines: lineBuffer.lines(),
      logDir: args.logDir,
    });
  });
  await browserWindow.loadURL(createLogViewerViewUrl({ logDir: args.logDir }));
  await tailer.start();
}

async function openLocalLogs(): Promise<void> {
  if (logViewerPreloadPath === null) {
    return;
  }

  if (logViewerWindow !== null && !logViewerWindow.isDestroyed()) {
    logViewerWindow.focus();
    return;
  }

  await loadLogViewerWindow({
    logDir: formatLogDirectory(),
    preloadPath: logViewerPreloadPath,
  });
}

async function openDataDirectory(): Promise<void> {
  const dataDir = resolveDataDirFromEnv({
    env: process.env,
    homeDir: homedir(),
  });
  const errorMessage = await shell.openPath(dataDir);
  if (errorMessage.length > 0) {
    desktopLogger.error(
      `[desktop] could not open the data directory ${dataDir}: ${errorMessage}`,
    );
  }
}

async function loadWindowUrl(args: LoadWindowUrlArgs): Promise<void> {
  startupErrorPage = null;
  currentWindowUrl = args.url;
  if (desktopWindowFactory === null) {
    return;
  }

  await desktopWindowFactory.loadUrl({
    responseTimeoutMs: args.responseTimeoutMs,
    url: args.url,
  });
}

async function loadLoadingView(): Promise<void> {
  bbAppLoaded = false;
  await loadWindowUrl({
    responseTimeoutMs: null,
    url: createLocalViewUrl({
      viewModel: {
        kind: "loading",
        message: "Starting local services and opening the bb workspace.",
        title: "Opening bb",
      },
    }),
  });
}

async function loadWindowsInstallerWaitView(): Promise<void> {
  bbAppLoaded = false;
  await loadWindowUrl({
    responseTimeoutMs: null,
    url: createLocalViewUrl({
      viewModel: {
        kind: "loading",
        message: "bb opens when the installer is done.",
        title: "Finishing the bb update",
      },
    }),
  });
}

async function loadStartupError(args: LoadStartupErrorArgs): Promise<void> {
  desktopLogger.error(
    args.logs.length === 0
      ? `[desktop] ${args.title}: ${args.details}`
      : `[desktop] ${args.title}: ${args.details}\nbb-app output:\n${args.logs}`,
  );
  await loadActionView({
    ...args,
    details:
      args.actions.length === 0
        ? `${args.details} Logs are under ${formatLogDirectory()}/.`
        : args.details,
  });
}

async function loadActionView(args: LoadStartupErrorArgs): Promise<void> {
  bbAppLoaded = false;
  const url = createLocalViewUrl({
    viewModel: {
      actions: args.actions,
      details: args.details,
      kind: "error",
      logText: args.logs,
      title: args.title,
    },
  });
  const loading = loadWindowUrl({ responseTimeoutMs: null, url });
  startupErrorPage =
    args.actions.length === 0
      ? null
      : { actions: args.actions.map((action) => action.id), url };
  await loading;
}

async function loadBbApp(serverUrl: string): Promise<void> {
  bbAppLoaded = true;
  const localSession = await ensureLocalBrowserSession({
    cookieJar: session.defaultSession.cookies,
    fetchImpl: (input, init) => fetch(input, init),
    label: desktopClientLabel(),
    now: Date.now,
    readAuthorization: readBuiltinLocalAuthorization,
    serverUrl: currentLocalServerUrl(),
    windowUrl: serverUrl,
  });
  if (localSession.kind === "failed" || localSession.kind === "no-token") {
    desktopLogger.warn(
      `[desktop] could not sign this window in to the local bb server (${localSession.kind}${localSession.kind === "failed" ? `: ${localSession.detail}` : ""}); it will show the sign-in screen`,
    );
  }
  await loadWindowUrl({ responseTimeoutMs: null, url: serverUrl });
  if (shouldOpenDevTools()) {
    desktopWindowFactory?.openDevTools();
  }
}

function shouldOpenDevTools(): boolean {
  return process.env.BB_DESKTOP_OPEN_DEVTOOLS === "1";
}

async function createApplicationWindow(
  args: CreateApplicationWindowArgs,
): Promise<DesktopBrowserWindow | null> {
  if (desktopWindowFactory === null) {
    return null;
  }

  const browserWindow = await desktopWindowFactory.createWindow({
    initialUrl: args.initialUrl,
    stateKey: args.stateKey,
  });
  if (bbAppLoaded && shouldOpenDevTools()) {
    browserWindow.webContents.openDevTools({ mode: "detach" });
  }
  return browserWindow;
}

async function stopOwnedRuntime(): Promise<void> {
  const runtime = currentRuntime;
  if (runtime === null || runtime.ownership !== "spawned") {
    setCurrentRuntime(null);
    return;
  }

  setCurrentRuntime(null);
  try {
    await runtime.bbProcess?.stop({
      killSignal: "SIGKILL",
      killTimeoutMs: OWNED_RUNTIME_KILL_TIMEOUT_MS,
      signal: "SIGTERM",
      timeoutMs: OWNED_RUNTIME_STOP_TIMEOUT_MS,
    });
  } finally {
    if (runtime.userDataPath !== null) {
      await clearOwnedRuntimePidFile({ userDataPath: runtime.userDataPath });
    }
  }
}

const quitController = createDesktopQuitController({
  async readStatus() {
    const runtime = currentRuntime;
    if (runtime === null || runtime.ownership !== "spawned") {
      return { confirmDesktopQuit: false, runningAgentCount: 0 };
    }
    const response = await fetch(
      new URL("/api/v1/system/quit-status", runtime.serverUrl),
      {
        signal: AbortSignal.timeout(3000),
      },
    );
    if (!response.ok)
      throw new Error(`Quit status request failed: ${response.status}`);
    return desktopQuitStatusSchema.parse(await response.json());
  },
  async confirm(count) {
    const localServerLabel =
      process.platform === "darwin"
        ? "this Mac's bb server"
        : "this computer's bb server";
    const options: MessageBoxOptions = {
      type: "warning",
      title: "Quit bb?",
      message:
        count === null
          ? `Agents may be working on ${localServerLabel}`
          : `${count} agent${count === 1 ? " is" : "s are"} working on ${localServerLabel}`,
      detail: `Quitting bb stops ${count === 1 ? "it" : "them"}.`,
      buttons: ["Quit anyway", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      checkboxLabel: "Don't ask again",
      checkboxChecked: false,
      noLink: true,
    };
    const parentWindow = getFocusedApplicationWindow();
    if (parentWindow !== null) {
      app.focus({ steal: true });
      parentWindow.show();
    }
    const result =
      parentWindow === null
        ? await dialog.showMessageBox(options)
        : await dialog.showMessageBox(parentWindow, options);
    return {
      quit: result.response === 0,
      dontAskAgain: result.checkboxChecked,
    };
  },
  async disableConfirmation() {
    const runtime = currentRuntime;
    if (runtime === null) return;
    const configResponse = await fetch(formatApiUrl(runtime.serverUrl), {
      signal: AbortSignal.timeout(3000),
    });
    if (!configResponse.ok)
      throw new Error(
        `Could not read general settings: ${configResponse.status}`,
      );
    const { generalSettings } = z
      .object({ generalSettings: appSettingsSchema.strip() })
      .parse(await configResponse.json());
    const response = await fetch(
      new URL("/api/v1/settings/general", runtime.serverUrl),
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...generalSettings, confirmDesktopQuit: false }),
        signal: AbortSignal.timeout(3000),
      },
    );
    if (!response.ok)
      throw new Error(`Could not save quit preference: ${response.status}`);
  },
  finishQuit,
  requestQuit: () => app.quit(),
  quitApplication() {
    if (appImageRelaunchPath !== null) {
      app.releaseSingleInstanceLock();
      const replacement = spawn(appImageRelaunchPath, process.argv.slice(1), {
        detached: true,
        stdio: "ignore",
      });
      replacement.on("error", (error) => desktopLogger.error(error.message));
      replacement.unref();
      appImageRelaunchPath = null;
    }
    app.quit();
  },
  onError: (error) =>
    desktopLogger.error(`Could not quit bb: ${String(error)}`),
});

async function finishQuit(): Promise<void> {
  quitting = true;
  stopServerMovedWatcher();
  desktopBrowserBrokerClient?.stop();
  desktopBrowserBroker?.dispose();
  stopSystemConfigSync();
  connectSessionRenewal?.stop();
  desktopUpdateService?.stop();
  desktopAutoUpdateService?.stop();
  desktopBrowserViewManager?.destroyAll();
  desktopFindViewManager?.destroyAll();
  await desktopWindowFactory
    ?.persistOpenWindows()
    .catch((error) =>
      desktopLogger.error(
        `Could not save desktop window state: ${String(error)}`,
      ),
    );
  for (const browserWindow of BrowserWindow.getAllWindows()) {
    browserWindow.hide();
  }
  await stopOwnedRuntime();
}

async function checkDesktopUpdates(): Promise<void> {
  await Promise.all([
    desktopUpdateService?.checkForUpdates(),
    desktopAutoUpdateService?.checkForUpdates(),
  ]);
}

async function installDesktopUpdate(): Promise<void> {
  if (
    desktopAutoUpdateService === null ||
    !desktopAutoUpdateService.getInfo().updateDownloaded
  )
    return;
  const appImagePath = process.env.APPIMAGE?.trim() ?? "";
  if (
    process.platform === "linux" &&
    (appImagePath.length === 0 || !canReplaceAppImage(appImagePath))
  ) {
    throw new Error("This AppImage cannot be replaced in place.");
  }
  await desktopWindowFactory?.persistOpenWindows();
  quitController.bypassConfirmation();
  try {
    await desktopAutoUpdateService.installUpdate();
  } catch (error) {
    quitController.restoreConfirmation();
    throw error;
  }
}

function registerDesktopUpdateIpc(): void {
  registerServerChoiceIpc({
    applicationWindowWebContentsIds,
    onListRequested: () => connectServerSync?.onListRequested(),
    list: getServerList,
    select: setActiveServerTarget,
    addServer() {
      void openSetServerUrlDialog(true);
    },
    signInToConnect() {
      openConnectSignIn(getFocusedApplicationWindow());
    },
    onError: (error) =>
      desktopLogger.error(`Could not switch server: ${String(error)}`),
  });
  registerDesktopWindowFocusIpc(applicationWindowWebContentsIds);
  registerDesktopAttentionIpc(applicationWindowWebContentsIds);
  registerDesktopClipboardIpc(applicationWindowWebContentsIds);
  ipcMain.handle(
    BB_DESKTOP_PAIR_SERVER_CHANNEL,
    async (event, payload: unknown): Promise<BbDesktopPairServerResult> => {
      if (
        !applicationWindowWebContentsIds.has(event.sender.id) ||
        event.senderFrame !== event.sender.mainFrame
      ) {
        throw new Error("Server sign-in is limited to bb windows");
      }
      const request = bbDesktopPairServerRequestSchema.parse(payload);
      return pairCurrentServer(request.code);
    },
  );
  ipcMain.on(BB_DESKTOP_ZOOM_COMMAND_CHANNEL, (event, payload: unknown) => {
    const parsed = bbDesktopZoomCommandSchema.safeParse(payload);
    if (parsed.success) {
      zoomWebContents(
        resolveApplicationWindow(event.sender)?.webContents,
        parsed.data,
      );
    }
  });
  ipcMain.handle(BB_DESKTOP_GET_INFO_CHANNEL, () => {
    return getCurrentDesktopInfo();
  });
  ipcMain.handle(BB_DESKTOP_GET_WINDOW_STATE_CHANNEL, (event) => {
    return getSenderDesktopWindowState(event);
  });
  ipcMain.handle(BB_DESKTOP_OPEN_SERVER_DAEMON_LOGS_CHANNEL, async () => {
    await openLocalLogs();
  });
  ipcMain.handle(BB_DESKTOP_OPEN_DATA_DIRECTORY_CHANNEL, async () => {
    await openDataDirectory();
  });
  ipcMain.handle(BB_DESKTOP_CHECK_FOR_UPDATES_CHANNEL, async () => {
    await checkDesktopUpdates();
    return getCurrentDesktopInfo();
  });
  ipcMain.handle(BB_DESKTOP_INSTALL_UPDATE_CHANNEL, installDesktopUpdate);
  ipcMain.on(
    BB_DESKTOP_SET_SPLIT_NAVIGATION_ENABLED_CHANNEL,
    (event, enabled: unknown, directionalCommands: unknown) => {
      if (
        !applicationWindowWebContentsIds.has(event.sender.id) ||
        event.senderFrame !== event.sender.mainFrame ||
        typeof enabled !== "boolean"
      ) {
        return;
      }
      const parsed = appCommandIdSchema
        .array()
        .safeParse(directionalCommands ?? []);
      if (!parsed.success) return;
      if (enabled) {
        splitNavigationEnabledWebContentsIds.add(event.sender.id);
        if (directionalCommands !== undefined) {
          splitNavigationCommandsByWebContentsId.set(
            event.sender.id,
            parsed.data,
          );
        }
      } else {
        splitNavigationEnabledWebContentsIds.delete(event.sender.id);
        splitNavigationCommandsByWebContentsId.delete(event.sender.id);
      }
    },
  );
  ipcMain.on(BB_DESKTOP_SET_THEME_CHANNEL, (_event, payload: unknown) => {
    const parsed = bbDesktopThemeSchema.safeParse(payload);
    if (!parsed.success) {
      return;
    }
    nativeTheme.themeSource = parsed.data;
  });
  ipcMain.on(STARTUP_ACTION_CHANNEL, (event, ...payload: unknown[]) => {
    const action = startupActionIdSchema.safeParse(payload[0]);
    const page = startupErrorPage;
    if (
      payload.length !== 1 ||
      !action.success ||
      page === null ||
      !page.actions.includes(action.data) ||
      !applicationWindowWebContentsIds.has(event.sender.id) ||
      event.senderFrame !== event.sender.mainFrame ||
      event.senderFrame?.url !== page.url
    ) {
      return;
    }
    void runStartupAction(action.data, resolveApplicationWindow(event.sender));
  });

  ipcMain.on(BB_DESKTOP_CLOSE_WINDOW_RESPONSE_CHANNEL, (event, payload) => {
    const pending = pendingCloseWindowRequests.get(event.sender.id);
    if (pending !== undefined) {
      clearTimeout(pending);
      pendingCloseWindowRequests.delete(event.sender.id);
    }
    if (payload === false) {
      resolveApplicationWindow(event.sender)?.close();
    }
  });
  ipcMain.handle(
    BB_DESKTOP_OPEN_APPLICATION_URL_CHANNEL,
    async (event, value: unknown) => {
      const owner = resolveApplicationWindow(event.sender);
      if (
        owner === null ||
        owner.webContents !== event.sender ||
        event.senderFrame !== event.sender.mainFrame
      )
        throw new Error("Application window is unavailable.");
      await openApplicationUrl(value);
    },
  );

  ipcMain.on(
    BB_DESKTOP_OPEN_EXTERNAL_URL_CHANNEL,
    (_event, payload: unknown) => {
      const url = resolveDesktopExternalUrl(payload);
      if (url !== null) {
        void shell.openExternal(url);
      }
    },
  );
}

interface DesktopBrowserWindowLifecycleArgs {
  browserWindow: BrowserWindow;
  manager: DesktopBrowserViewManager;
}

const WINDOW_RESIZE_SETTLE_MS = 200;

function registerDesktopBrowserWindowLifecycle({
  browserWindow,
  manager,
}: DesktopBrowserWindowLifecycleArgs): void {
  const hostWebContentsId = browserWindow.webContents.id;
  let resizeSettleTimer: NodeJS.Timeout | null = null;
  const endWindowResize = () => {
    if (resizeSettleTimer !== null) {
      clearTimeout(resizeSettleTimer);
      resizeSettleTimer = null;
    }
    if (!browserWindow.isDestroyed()) {
      manager.endWindowResize(browserWindow);
    }
  };
  browserWindow.on("resize", () => {
    manager.beginWindowResize(browserWindow);
    if (resizeSettleTimer !== null) {
      clearTimeout(resizeSettleTimer);
    }
    resizeSettleTimer = setTimeout(endWindowResize, WINDOW_RESIZE_SETTLE_MS);
  });
  browserWindow.on("resized", endWindowResize);
  browserWindow.once("closed", () => {
    if (resizeSettleTimer !== null) {
      clearTimeout(resizeSettleTimer);
      resizeSettleTimer = null;
    }
    manager.releaseWindow(hostWebContentsId);
  });
}

async function spawnOwnedRuntime(
  args: StartOwnedRuntimeArgs,
): Promise<OwnedRuntime> {
  const bbProcess = startBbAppProcess({
    bridgePath: args.bridgePath,
    cwd: homedir(),
    env: {
      ...process.env,
      [APP_SURFACE_ENV_NAME]: APP_SURFACE_DESKTOP,
    },
    logLineLimit: PROCESS_LOG_LINE_LIMIT,
    runtime: resolveBbAppProcessRuntime({
      env: process.env,
      isPackaged: app.isPackaged,
      platform: process.platform,
      processExecPath: process.execPath,
    }),
  });
  const updater = desktopAutoUpdateService;
  if (updater !== null) {
    attachServerUpdateControl({
      child: bbProcess.childProcess,
      getInfo: () => ({
        ...updater.getInfo(),
        downloadState: updater.getInfo().downloadState ?? "idle",
        supported:
          shouldEnableDesktopAutoUpdate({
            env: process.env,
            isPackaged: app.isPackaged,
          }) &&
          resolveDesktopUpdateSupport({
            canReplaceAppImage,
            env: process.env,
            platform: resolveBbDesktopPlatform(process.platform),
          }).autoUpdate,
      }),
      check: checkDesktopUpdates,
      install: installDesktopUpdate,
      subscribe: (listener) => updater.subscribe(listener),
    });
  }
  const runtime: DesktopRuntime = {
    bbProcess,
    ownership: "spawned",
    serverUrl: args.serverUrl,
    userDataPath: args.userDataPath,
  };
  await writeOwnedRuntimePidFile({
    bridgePath: args.bridgePath,
    pid: bbProcess.pid,
    serverUrl: args.serverUrl,
    userDataPath: args.userDataPath,
  });
  setCurrentRuntime(runtime);
  void bbProcess.exit.then(() => {
    void clearOwnedRuntimePidFile({ userDataPath: args.userDataPath });
  });
  return { bbProcess, runtime };
}

function reportOwnedRuntimeExit({ bbProcess, runtime }: OwnedRuntime): void {
  void bbProcess.exit.then((exit) => {
    if (quitting || currentRuntime !== runtime) {
      return;
    }
    setCurrentRuntime(null);
    if (localServerMove !== null) {
      desktopLogger.warn(
        `[desktop] the Electron-owned bb-app process that runs this computer as a machine stopped with ${formatExitResult(exit)}`,
      );
      return;
    }
    void (async () => {
      const serviceProbe = await waitForBuiltinServerService({
        serverUrl: runtime.serverUrl,
        start: false,
      });
      if (serviceProbe !== null && currentRuntime === null && !quitting) {
        desktopLogger.info(
          `[desktop] the bb background service took over ${serviceProbe.serverUrl}`,
        );
        attachToServer(serviceProbe.serverUrl);
        return;
      }
      await loadStartupError({
        details: `The Electron-owned bb-app process stopped with ${formatExitResult(
          exit,
        )}.`,
        logs: bbProcess.logs.text(),
        actions: [],
        title: "bb stopped",
      });
    })();
  });
}

function attachToServer(serverUrl: string): void {
  setCurrentRuntime({
    bbProcess: null,
    ownership: "attached",
    serverUrl,
    userDataPath: null,
  });
  startSystemConfigSync(serverUrl);
  refreshApplicationMenu();
}

async function waitForBuiltinServerService(args: {
  serverUrl: string;
  start: boolean;
}): Promise<CompatibleServerProbeResult | null> {
  const unit = await findBuiltinServerService(builtinDataDir);
  if (unit === null) {
    return null;
  }
  if (args.start) {
    const failure = await startBuiltinServerService({ restart: false, unit });
    if (failure !== null) {
      desktopLogger.warn(
        `[desktop] could not start the bb background service ${unit.file}: ${failure}`,
      );
    }
  }
  const probe = await waitForCompatibleServer({
    fetchImpl: localServerFetch,
    intervalMs: STARTUP_POLL_INTERVAL_MS,
    serverUrl: args.serverUrl,
    timeoutMs: STARTUP_TIMEOUT_MS,
  });
  if (probe.kind !== "compatible") {
    desktopLogger.warn(
      `[desktop] the bb background service ${unit.file} did not answer at ${args.serverUrl}: ${probe.reason}`,
    );
    return null;
  }
  return probe;
}

async function restartStaleServerService(
  probe: CompatibleServerProbeResult,
): Promise<CompatibleServerProbeResult> {
  const appRoot = desktopServiceAppRoot;
  if (appRoot === null || builtinDataDir === null) {
    return probe;
  }
  const unit = await findBuiltinServerService(builtinDataDir);
  if (unit === null) {
    return probe;
  }
  const details = await readForeignRuntimeDetails({
    dataDir: builtinDataDir,
    serverUrl: probe.serverUrl,
  });
  const desktopVersion = getDesktopVersion(process.env.BB_DESKTOP_VERSION);
  if (
    details === null ||
    !shouldRestartStaleServerService({
      appRoot,
      desktopVersion,
      runtimeEntryPath: details.entryPath,
      runtimeVersion: details.version,
    })
  ) {
    return probe;
  }
  desktopLogger.info(
    `[desktop] restarting the bb background service: it runs bb ${details.version} from this app, which is now ${desktopVersion}`,
  );
  await loadLoadingView();
  const failure = await startBuiltinServerService({ restart: true, unit });
  if (failure !== null) {
    desktopLogger.warn(
      `[desktop] could not restart the bb background service ${unit.file}: ${failure}`,
    );
    return probe;
  }
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const current = await readForeignRuntimeDetails({
      dataDir: builtinDataDir,
      serverUrl: probe.serverUrl,
    });
    if (current !== null && current.pid !== details.pid) {
      const restarted = await waitForBuiltinServerService({
        serverUrl: probe.serverUrl,
        start: false,
      });
      return restarted ?? probe;
    }
    await new Promise<void>((resolvePromise) => {
      setTimeout(resolvePromise, STARTUP_POLL_INTERVAL_MS);
    });
  }
  return probe;
}

async function waitForWindowsInstallerToFinish(): Promise<boolean> {
  if (!app.isPackaged || process.platform !== "win32") {
    return false;
  }
  const result = await waitForWindowsInstaller({
    command: createWindowsInstallerWaitCommand({
      appId: DESKTOP_RELEASE_INFO.appId,
      systemRoot: process.env.SystemRoot,
      timeoutMs: WINDOWS_INSTALLER_WAIT_TIMEOUT_MS,
    }),
    onWaiting: () => {
      desktopLogger.info(
        "[desktop] bb-app exited while a bb installer is running; waiting for it to finish",
      );
      void loadWindowsInstallerWaitView();
    },
    timeoutMs: WINDOWS_INSTALLER_WAIT_TIMEOUT_MS,
  });
  if (result !== "not-running") {
    desktopLogger.info(`[desktop] bb installer wait ended: ${result}`);
  }
  return result === "finished" && !quitting;
}

async function waitForOwnedRuntimeReady(
  bbProcess: BbAppProcess,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const result = await Promise.race([
    bbProcess.ready.then(() => "ready" as const),
    new Promise<"timed-out">((resolveTimeout) => {
      timer = setTimeout(() => resolveTimeout("timed-out"), STARTUP_TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);
  if (result === "timed-out") {
    desktopLogger.warn(
      `[desktop] bb-app did not report this computer connected within ${STARTUP_TIMEOUT_MS}ms; opening bb anyway`,
    );
  }
}

async function startOwnedRuntime(
  args: StartOwnedRuntimeArgs,
): Promise<DesktopRuntime | null> {
  const ownedRuntime = await spawnOwnedRuntime(args);
  const { bbProcess, runtime } = ownedRuntime;

  const raceResult = await Promise.race<StartupRaceResult>([
    waitForCompatibleServer({
      fetchImpl: localServerFetch,
      intervalMs: STARTUP_POLL_INTERVAL_MS,
      serverUrl: args.serverUrl,
      timeoutMs: STARTUP_TIMEOUT_MS,
    }).then(async (result) => {
      if (result.kind === "compatible") {
        await waitForOwnedRuntimeReady(bbProcess);
      }
      return { kind: "server-probe", result };
    }),
    bbProcess.exit.then((exit) => ({
      exit,
      kind: "process-exited",
    })),
  ]);

  if (raceResult.kind === "process-exited") {
    setCurrentRuntime(null);
    if (await waitForWindowsInstallerToFinish()) {
      return startOwnedRuntime(args);
    }
    await loadStartupError({
      details: `bb-app exited before the server was ready with ${formatExitResult(
        raceResult.exit,
      )}.`,
      logs: bbProcess.logs.text(),
      actions: [],
      title: "Could not start bb",
    });
    return null;
  }

  if (raceResult.result.kind === "compatible") {
    reportOwnedRuntimeExit(ownedRuntime);
    return runtime;
  }

  await loadStartupError({
    details:
      raceResult.result.kind === "incompatible"
        ? `Port ${args.serverUrl} is responding, but it does not look like bb: ${raceResult.result.reason}.`
        : `Timed out waiting for bb at ${args.serverUrl}: ${raceResult.result.reason}.`,
    logs: bbProcess.logs.text(),
    actions: [],
    title: "Could not start bb",
  });
  await stopOwnedRuntime();
  return null;
}

interface InitializeRuntimeArgs {
  bridgePath: string;
  serverUrl: string;
  userDataPath: string;
}

function shouldAskBeforeAttaching(): boolean {
  if (!app.isPackaged || existingServerDialogPreloadPath === null) {
    return false;
  }
  if (process.env.BB_DESKTOP_ATTACH_WITHOUT_PROMPT === "1") {
    return false;
  }
  return (process.env.BB_DESKTOP_APP_URL ?? "").trim().length === 0;
}

async function waitForServerToStop(serverUrl: string): Promise<boolean> {
  const deadline = Date.now() + FOREIGN_RUNTIME_STOP_TIMEOUT_MS;
  while (Date.now() <= deadline) {
    const probe = await probeBbServer({
      fetchImpl: localServerFetch,
      serverUrl,
      timeoutMs: ATTACH_PROBE_TIMEOUT_MS,
    });
    if (probe.kind === "unavailable") {
      return true;
    }
    await new Promise<void>((resolvePromise) => {
      setTimeout(resolvePromise, STARTUP_POLL_INTERVAL_MS);
    });
  }
  return false;
}

type ExistingServerDecision = "attach" | "quit" | "start-fresh";

async function decideOnExistingServer(
  probe: CompatibleServerProbeResult,
): Promise<ExistingServerDecision> {
  if (!shouldAskBeforeAttaching()) {
    return "attach";
  }
  if ((await findBuiltinServerService(builtinDataDir)) !== null) {
    return "attach";
  }

  const preloadPath = existingServerDialogPreloadPath;
  if (preloadPath === null) {
    return "attach";
  }

  const details = await readForeignRuntimeDetails({
    dataDir: probe.dataDir,
    serverUrl: probe.serverUrl,
  });
  const choice = await openExistingServerDialog({
    details,
    parentWindow: getFocusedApplicationWindow(),
    preloadPath,
    serverUrl: probe.serverUrl,
  });

  if (choice === "quit") {
    return "quit";
  }
  if (choice === "connect" || details === null) {
    return "attach";
  }

  const stopResult = await stopForeignRuntime({
    details,
    killTimeoutMs: FOREIGN_RUNTIME_KILL_TIMEOUT_MS,
    timeoutMs: FOREIGN_RUNTIME_STOP_TIMEOUT_MS,
  });
  if (stopResult.kind === "unverified") {
    await loadStartupError({
      details:
        `The bb at ${probe.serverUrl} records process ${String(stopResult.pid)}, but that ` +
        "process no longer matches the record. bb did not stop it. Stop it yourself, then open bb again.",
      logs: "",
      actions: [],
      title: "Could not stop the running bb",
    });
    return "quit";
  }
  if (stopResult.kind === "still-running") {
    await loadStartupError({
      details: `bb could not stop process ${String(stopResult.pid)}, even after SIGKILL.`,
      logs: "",
      actions: [],
      title: "Could not stop the running bb",
    });
    return "quit";
  }
  if (stopResult.kind === "replaced") {
    await loadStartupError({
      details:
        `Another bb started at ${probe.serverUrl} while the question was open, so bb stopped nothing. ` +
        "Open bb again to see the copy that runs now.",
      logs: "",
      actions: [],
      title: "Could not stop the running bb",
    });
    return "quit";
  }
  if (!(await waitForServerToStop(probe.serverUrl))) {
    await loadStartupError({
      details: `The bb at ${probe.serverUrl} stopped, but the address is still in use.`,
      logs: "",
      actions: [],
      title: "Could not stop the running bb",
    });
    return "quit";
  }
  return "start-fresh";
}

async function initializeRuntime(args: InitializeRuntimeArgs): Promise<void> {
  const existingProbe = await probeBbServer({
    fetchImpl: localServerFetch,
    serverUrl: args.serverUrl,
    timeoutMs: ATTACH_PROBE_TIMEOUT_MS,
  });

  if (existingProbe.kind === "compatible") {
    const decision = await decideOnExistingServer(existingProbe);
    if (decision === "quit") {
      app.quit();
      return;
    }
    if (decision === "start-fresh") {
      await loadLoadingView();
      const freshRuntime = await startOwnedRuntime({
        bridgePath: args.bridgePath,
        serverUrl: args.serverUrl,
        userDataPath: args.userDataPath,
      });
      if (freshRuntime !== null) {
        await loadBbApp(freshRuntime.serverUrl);
        startSystemConfigSync(freshRuntime.serverUrl);
        refreshApplicationMenu();
      }
      return;
    }

    const attachedProbe = await restartStaleServerService(existingProbe);
    attachToServer(attachedProbe.serverUrl);
    await loadBbApp(
      resolveDesktopWindowUrl({
        env: process.env,
        serverUrl: attachedProbe.serverUrl,
      }),
    );
    return;
  }

  if (existingProbe.kind === "incompatible") {
    await loadStartupError({
      details: `Port ${args.serverUrl} is already in use, but it is not a compatible bb server: ${existingProbe.reason}.`,
      logs: "",
      actions: [],
      title: "Port conflict",
    });
    return;
  }

  const serviceProbe = await waitForBuiltinServerService({
    serverUrl: args.serverUrl,
    start: true,
  });
  if (serviceProbe !== null) {
    attachToServer(serviceProbe.serverUrl);
    await loadBbApp(
      resolveDesktopWindowUrl({
        env: process.env,
        serverUrl: serviceProbe.serverUrl,
      }),
    );
    return;
  }

  const runtime = await startOwnedRuntime({
    bridgePath: args.bridgePath,
    serverUrl: args.serverUrl,
    userDataPath: args.userDataPath,
  });
  if (runtime !== null) {
    await loadBbApp(runtime.serverUrl);
    startSystemConfigSync(runtime.serverUrl);
    refreshApplicationMenu();
  }
}

async function runDesktopApp(): Promise<void> {
  const applicationName = app.isPackaged
    ? DESKTOP_RELEASE_INFO.applicationName
    : "bb-dev";
  app.setName(applicationName);
  installAboutPanel(applicationName);

  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  app.on("second-instance", () => {
    if (desktopWindowFactory?.focusFirstWindow() === true) {
      return;
    }
    void createApplicationWindow({
      initialUrl: currentWindowUrl,
      stateKey: null,
    });
  });
  app.on("before-quit", (event) => quitController.beforeQuit(event));
  nativeAutoUpdater.on("before-quit-for-update", () =>
    quitController.bypassConfirmation(),
  );
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
  app.on("activate", () => {
    if (desktopWindowFactory?.hasOpenWindows() === false) {
      void createApplicationWindow({
        initialUrl: currentWindowUrl,
        stateKey: null,
      });
    }
  });
  app.on("did-become-active", () => {
    void desktopUpdateService?.checkAfterActive();
    void desktopAutoUpdateService?.checkAfterActive();
    refreshRemoteSystemConfig?.();
    connectSessionRenewal?.renewIfDue();
    void deviceSessionKeeper?.refresh();
  });
  powerMonitor.on("resume", () => {
    void deviceSessionKeeper?.refresh();
  });
  if (process.platform !== "darwin") {
    app.on("web-contents-created", (_event, webContents) => {
      guardMenuBarAgainstShiftAlt(webContents);
    });
  }
  app.on("browser-window-created", (_event, browserWindow) => {
    const webContentsId = browserWindow.webContents.id;
    windowCrashRecoveries.set(
      webContentsId,
      watchRendererCrashes({
        describeWindow: () => `window "${browserWindow.getTitle()}"`,
        logger: desktopLogger,
        onRendererGone() {
          if (applicationWindowWebContentsIds.has(webContentsId)) {
            desktopBrowserViewManager?.prepareWindowReload(browserWindow);
          }
        },
        webContents: browserWindow.webContents,
      }),
    );
    browserWindow.once("closed", () => {
      windowCrashRecoveries.delete(webContentsId);
    });
    browserWindow.on("session-end", () => quitController.bypassConfirmation());
    if (desktopBrowserViewManager === null) {
      return;
    }
    registerDesktopBrowserWindowLifecycle({
      browserWindow,
      manager: desktopBrowserViewManager,
    });
  });
  registerDesktopShutdownSignalHandlers({
    exitProcess(code) {
      process.exitCode = code;
    },
    processEvents: process,
    quitApplication() {
      app.quit();
    },
    async stopOwnedRuntime() {
      quitting = true;
      quitController.bypassConfirmation();
      await stopOwnedRuntime();
    },
  });

  app.setAppUserModelId(
    DESKTOP_RELEASE_CHANNEL === "nightly"
      ? "dev.bb.desktop.nightly"
      : "dev.bb.desktop",
  );
  const hostEnvironmentRefresh = app.isPackaged
    ? hostToolchain.refresh()
    : null;
  void hostEnvironmentRefresh?.catch(() => {});
  await app.whenReady();
  powerMonitor.on("shutdown", () => {
    quitController.bypassConfirmation();
    app.quit();
  });
  if (app.isPackaged) {
    await session.defaultSession.clearCache();
  }

  const paths = createDesktopPathContext();
  const devIcon = !paths.isPackaged || process.env.BB_DESKTOP_DEV_ICON === "1";
  const iconPath = resolveDesktopIconPath({
    devIcon,
    packagedIconFileName: DESKTOP_RELEASE_INFO.iconFileName,
    paths,
  });
  const bridgePath = resolveDesktopBridgePath({ paths });
  desktopServiceAppRoot = paths.isPackaged ? paths.resourcesPath : null;
  const resolvedLogViewerPreloadPath = join(
    paths.appPath,
    "dist",
    "log-viewer-preload.cjs",
  );
  const preloadPath = join(paths.appPath, "dist", "preload.cjs");
  const browserPagePreloadPath = join(
    paths.appPath,
    "dist",
    "browser-page-preload.cjs",
  );
  const findBarPreloadPath = join(
    paths.appPath,
    "dist",
    "find-bar-preload.cjs",
  );
  const resolvedExistingServerDialogPreloadPath = join(
    paths.appPath,
    "dist",
    "existing-server-dialog-preload.cjs",
  );
  const resolvedServerUrlDialogPreloadPath = join(
    paths.appPath,
    "dist",
    "server-url-dialog-preload.cjs",
  );
  const {
    context: { serverUrl },
  } = await resolveBbAppRuntimeState({
    entrypointUrl: pathToFileURL(bridgePath).href,
    env: process.env,
    homeDir: homedir(),
    options: { help: false },
    serverUrlMode: "local",
  });
  builtinServerUrl = serverUrl;
  desktopBridgePath = bridgePath;
  const desktopVersion = getDesktopVersion(process.env.BB_DESKTOP_VERSION);
  const desktopPlatform = resolveBbDesktopPlatform(process.platform);
  const desktopUpdateFeedUrl = resolveDesktopUpdateFeedUrl({
    env: process.env,
    platform: desktopPlatform,
  });
  const userDataPath = app.getPath("userData");
  desktopUserDataPath = userDataPath;

  assertPathExists({ label: "bb-app bridge", path: bridgePath });
  assertPathExists({
    label: "existing server dialog preload script",
    path: resolvedExistingServerDialogPreloadPath,
  });
  assertPathExists({
    label: "log viewer preload script",
    path: resolvedLogViewerPreloadPath,
  });
  assertPathExists({ label: "preload script", path: preloadPath });
  assertPathExists({
    label: "browser page preload script",
    path: browserPagePreloadPath,
  });
  assertPathExists({
    label: "find bar preload script",
    path: findBarPreloadPath,
  });
  assertPathExists({
    label: "server URL dialog preload script",
    path: resolvedServerUrlDialogPreloadPath,
  });
  assertPathExists({ label: "app icon", path: iconPath });

  if (process.platform === "darwin" && app.dock !== undefined && devIcon) {
    app.dock.setIcon(iconPath);
  }
  serverTargetStore = createServerTargetStore({
    storagePath: join(userDataPath, SERVER_TARGET_FILE_NAME),
  });
  await serverTargetStore.load();
  await serverTargetStore.adoptConnectServers(listMenuConnectServers());
  const dataDir = resolveDataDirFromEnv({
    env: process.env,
    homeDir: homedir(),
  });
  builtinDataDir = dataDir;
  serverMoveNoticeStore = createServerMoveNoticeStore({
    storagePath: join(userDataPath, SERVER_MOVE_NOTICE_FILE_NAME),
  });
  machineServiceNoticeStore = createServerMoveNoticeStore({
    storagePath: join(userDataPath, MACHINE_SERVICE_NOTICE_FILE_NAME),
  });
  connectCredentialCache = createConnectCredentialCache({
    encryption: safeStorage,
    userDataPath,
  });
  deviceCredentialStore = createDeviceCredentialStore({
    encryption: safeStorage,
    userDataPath,
  });
  cachedConnectCredential = await connectCredentialCache.read();
  connectSessionRenewal = createConnectSessionRenewal({
    async authenticate(remoteServerUrl, isCurrent) {
      const target = serverTargetStore?.getTarget();
      if (target?.kind !== "connect" || target.server.url !== remoteServerUrl) {
        return { detail: "the app no longer targets this server", ok: false };
      }
      const result = await authenticateConnectTarget(
        remoteServerUrl,
        target.server.handle,
        isCurrent,
      );
      return result.ok
        ? result
        : { detail: `${result.code}: ${result.detail}`, ok: false };
    },
    log: (message) => {
      desktopLogger.warn(`[desktop] ${message}`);
    },
  });

  registerDesktopUpdateIpc();
  desktopFindViewManager = createDesktopFindViewManager({
    logger: desktopLogger,
    preloadPath: findBarPreloadPath,
  });
  ipcMain.on(BB_DESKTOP_OPEN_WINDOW_FIND_CHANNEL, (event, payload: unknown) => {
    if (
      !applicationWindowWebContentsIds.has(event.sender.id) ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      return;
    }
    const parsed = bbDesktopWindowFindRequestSchema.safeParse(payload);
    const browserWindow = resolveApplicationWindow(event.sender);
    if (!parsed.success || browserWindow === null) {
      return;
    }
    desktopFindViewManager?.open(browserWindow, parsed.data);
  });
  ipcMain.on(BB_DESKTOP_RELOAD_WINDOW_CHANNEL, (event) => {
    if (
      !applicationWindowWebContentsIds.has(event.sender.id) ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      return;
    }
    const browserWindow = resolveApplicationWindow(event.sender);
    if (browserWindow !== null) {
      reloadApplicationWindow(browserWindow, false);
    }
  });
  void removeLegacyAutomationPartitions(userDataPath).catch(() => {});
  desktopBrowserViewManager = createDesktopBrowserViewManager({
    pagePreloadPath: browserPagePreloadPath,
    dispatchAppCommand({ command, hostWebContentsId }) {
      const browserWindow = BrowserWindow.getAllWindows().find(
        (candidate) => candidate.webContents.id === hostWebContentsId,
      );
      if (browserWindow === undefined) {
        return;
      }
      sendToApplicationRenderer(
        browserWindow,
        BB_DESKTOP_APP_COMMAND_CHANNEL,
        command,
      );
    },
    focusHostWebContents(hostWebContentsId) {
      const browserWindow = BrowserWindow.getAllWindows().find(
        (candidate) => candidate.webContents.id === hostWebContentsId,
      );
      if (browserWindow !== undefined) {
        browserWindow.webContents.focus();
      }
    },
    resolveAppCommand(input, hostWebContentsId) {
      return resolveDesktopBrowserAppCommand({
        input,
        platform: process.platform,
        keybindings: currentAppKeybindings,
        splitNavigationEnabled:
          splitNavigationEnabledWebContentsIds.has(hostWebContentsId),
        splitNavigationCommands:
          splitNavigationCommandsByWebContentsId.get(hostWebContentsId),
      });
    },
  });
  registerDesktopBrowserIpc(desktopBrowserViewManager);
  const browserImportService = createBrowserImportService({
    context: {
      platform: process.platform,
      home: homedir(),
      configHome: process.env.XDG_CONFIG_HOME,
      excludedDirectories: [app.getPath("userData")],
    },
    resolveIcon: (appPath) => readMacAppIcon(appPath),
    log(message, details) {
      desktopLogger.info(
        `[desktop] ${message}${details ? ` ${JSON.stringify(details)}` : ""}`,
      );
    },
  });
  desktopBrowserBroker = createDesktopBrowserBroker({
    manager: desktopBrowserViewManager,
    product: `Chrome/${process.versions.chrome}`,
    browserImport: browserImportService,
  });
  ipcMain.handle(
    BB_DESKTOP_BROWSER_LIST_IMPORT_SOURCES_CHANNEL,
    async (event) => {
      if (!applicationWindowWebContentsIds.has(event.sender.id)) return null;
      return { sources: await browserImportService.listSources() };
    },
  );
  ipcMain.handle(
    BB_DESKTOP_BROWSER_IMPORT_COOKIES_CHANNEL,
    async (event, payload: unknown) => {
      const parsed =
        bbDesktopBrowserImportCookiesRequestSchema.safeParse(payload);
      if (
        !parsed.success ||
        !applicationWindowWebContentsIds.has(event.sender.id)
      )
        return null;
      const manager = desktopBrowserViewManager;
      if (!manager) return null;
      return browserImportService.importCookies(
        {
          sourceId: parsed.data.sourceId,
          sourceProfileDirectory: parsed.data.sourceProfileDirectory,
        },
        manager.session(),
      );
    },
  );
  ipcMain.on(
    BB_DESKTOP_BROWSER_OPEN_FULL_DISK_ACCESS_SETTINGS_CHANNEL,
    (event) => {
      if (
        !applicationWindowWebContentsIds.has(event.sender.id) ||
        process.platform !== "darwin"
      )
        return;
      void shell.openExternal(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
      );
    },
  );
  ipcMain.handle(BB_DESKTOP_BROWSER_TARGET_CHANNEL, (event) => {
    return applicationWindowWebContentsIds.has(event.sender.id)
      ? (desktopBrowserBroker?.getTarget(event.sender.id) ?? null)
      : null;
  });
  ipcMain.handle(
    BB_DESKTOP_BROWSER_GET_CONTROL_CHANNEL,
    (event, payload: unknown) => {
      const parsed = bbDesktopBrowserTabRefSchema.safeParse(payload);
      return parsed.success &&
        applicationWindowWebContentsIds.has(event.sender.id)
        ? (desktopBrowserBroker?.getControl(
            event.sender.id,
            parsed.data.tabId,
          ) ?? null)
        : null;
    },
  );
  ipcMain.on(
    BB_DESKTOP_BROWSER_RELEASE_CONTROL_CHANNEL,
    (event, payload: unknown) => {
      const parsed = bbDesktopBrowserTabRefSchema.safeParse(payload);
      if (
        parsed.success &&
        applicationWindowWebContentsIds.has(event.sender.id)
      )
        desktopBrowserBroker?.takeOver(event.sender.id, parsed.data.tabId);
    },
  );
  desktopBrowserBrokerClient = createDesktopBrowserBrokerClient({
    broker: desktopBrowserBroker,
    fetchImpl: createLocalServerFetch({
      fetchImpl: (input, init) =>
        net.fetch(input instanceof URL ? input.toString() : input, init),
      readAuthorization: readBuiltinLocalAuthorization,
      serverUrl: currentLocalServerUrl,
    }),
    dataDir,
    homeDir: homedir(),
    getServerUrl() {
      const target = serverTargetStore?.getTarget();
      if (target?.kind === "connect") return target.server.url;
      if (target?.kind === "custom") return target.url;
      return currentRuntime?.serverUrl ?? builtinServerUrl;
    },
  });
  const browserWindowCreator: DesktopBrowserWindowCreator = {
    create(options) {
      return new BrowserWindow(options);
    },
  };
  logViewerPreloadPath = resolvedLogViewerPreloadPath;
  serverUrlDialogPreloadPath = resolvedServerUrlDialogPreloadPath;
  existingServerDialogPreloadPath = resolvedExistingServerDialogPreloadPath;
  desktopWindowFactory = createDesktopWindowFactory({
    browserWindowCreator,
    createWindowStateKey() {
      return `window-${randomUUID()}`;
    },
    shouldUseDarkColors() {
      return nativeTheme.shouldUseDarkColors;
    },
    displayWorkAreas: null,
    icon: nativeImage.createFromPath(iconPath),
    isLinuxTransparent: hasLinuxWindowArgument({
      argument: LINUX_TRANSPARENT_WINDOW_ARGUMENT,
      argv: process.argv,
      platform: process.platform,
    }),
    isMac: process.platform === "darwin",
    isLinuxFrameless: hasLinuxWindowArgument({
      argument: LINUX_FRAMELESS_WINDOW_ARGUMENT,
      argv: process.argv,
      platform: process.platform,
    }),
    isQuitting() {
      return quitting;
    },
    openExternalUrl(openArgs) {
      void shell.openExternal(openArgs.url);
    },
    onWindowCreated: registerApplicationWindow,
    shouldCloseWindow: () =>
      quitController.shouldCloseWindow(
        process.platform,
        BrowserWindow.getAllWindows().length === 1,
      ),
    preloadPath,
    userDataPath,
  });
  installLogViewerIpcHandlers();

  await loadLoadingView();
  await desktopWindowFactory.restoreSavedWindows({
    initialUrl: currentWindowUrl,
  });

  if (hostEnvironmentRefresh !== null) {
    await hostEnvironmentRefresh;
    Object.assign(process.env, hostToolchain.environment());
  }
  if (quitting) return;

  await reapStaleOwnedRuntime({
    signal: "SIGTERM",
    timeoutMs: 5_000,
    userDataPath,
  });
  if (quitting) return;

  connectServerSync = createConnectServerSync({
    fetchImpl: localServerFetch,
    getAccountSession: readConnectAccountSession,
    getCredential: () => cachedConnectCredential,
    getLocalServerUrl: () =>
      localServerMove === null ? (currentRuntime?.serverUrl ?? null) : null,
    onUnauthorized() {
      void clearCachedConnectCredential();
    },
    onSkipped(reason) {
      connectServerSyncSkipReason = reason;
      refreshApplicationMenu();
    },
    onServers(servers) {
      connectAccountServers = servers;
      connectServerSyncSkipReason = null;
      const selected = serverTargetStore?.getConnectServer() ?? null;
      const synced = servers.find(
        (server) => server.handle === selected?.handle,
      );
      if (synced !== undefined) {
        void serverTargetStore?.refreshConnectServer({
          handle: synced.handle,
          name: synced.name,
          url: synced.url,
        });
      }
      void adoptSavedConnectServers();
    },
    log: (message) => {
      desktopLogger.info(`[desktop] ${message}`);
    },
  });
  connectServerSync.start();

  const desktopUpdateSupport = resolveDesktopUpdateSupport({
    canReplaceAppImage,
    env: process.env,
    platform: desktopPlatform,
  });
  desktopUpdateService = createDesktopUpdateService({
    channel: DESKTOP_RELEASE_CHANNEL,
    currentVersion: desktopVersion,
    enabled:
      desktopUpdateSupport.versionCheck &&
      (app.isPackaged || process.env.BB_DESKTOP_VERSION_CHECK === "1"),
    feedUrl: desktopUpdateFeedUrl,
    logger: desktopLogger,
    platform: desktopPlatform,
  });
  desktopAutoUpdateService = createDesktopAutoUpdateService({
    currentVersion: desktopVersion,
    enabled:
      desktopUpdateSupport.autoUpdate &&
      shouldEnableDesktopAutoUpdate({
        env: process.env,
        isPackaged: app.isPackaged,
      }),
    forceDevUpdateConfig:
      !app.isPackaged && process.env.BB_DESKTOP_AUTO_UPDATE === "1",
    logger: desktopLogger,
    platform: desktopPlatform,
    updater: createElectronAutoUpdaterAdapter(
      autoUpdater,
      nativeAutoUpdater,
      process.platform === "linux" && process.env.APPIMAGE
        ? {
            path: process.env.APPIMAGE,
            relaunch: (execPath) => {
              appImageRelaunchPath = execPath;
            },
          }
        : null,
    ),
  });
  desktopUpdateService.subscribe(() => {
    sendDesktopInfoChanged();
  });
  desktopAutoUpdateService.subscribe(() => {
    sendDesktopInfoChanged();
  });
  if (desktopUpdateSupport.versionCheck) {
    desktopUpdateService.start();
  }
  if (desktopUpdateSupport.autoUpdate) {
    desktopAutoUpdateService.start();
  } else {
    desktopLogger.info(
      "Desktop auto-install is disabled: only the Linux AppImage build can replace itself. Version checks still report new releases.",
    );
  }

  refreshApplicationMenu();
  await activateLocalServerMoveIfLocked();
  if (
    serverTargetStore.getTarget().kind === "builtin" &&
    localServerMove === null
  ) {
    startServerMovedWatcher();
    await initializeRuntime({ bridgePath, serverUrl, userDataPath });
  } else {
    await applyServerTarget();
    connectServerSync.syncNow().catch(() => {});
  }
}

void runDesktopApp().catch((error) => {
  const message =
    error instanceof Error ? (error.stack ?? error.message) : String(error);
  void loadStartupError({
    details: message,
    logs: "",
    actions: [],
    title: "Could not open bb",
  });
});
