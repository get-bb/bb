import {
  compareBridgeVersions,
  isBridgeUsable,
  NATIVE_BRIDGE_GLOBAL,
  parseBridgeServers,
  parseNativeShellHandshake,
  parseShellToPageEvent,
  safeAreaInsetsSchema,
  type ActionSheet,
  type BridgeServer,
  type ChromeSnapshot,
  type NativeScreen,
  type NativeCapability,
  type NativeShellHandshake,
  type PageCapability,
  type SafeAreaInsets,
  type ShellToPageEvent,
} from "@bb/mobile-bridge";

interface NativeBridgeGlobal {
  post(message: unknown): void;
  request(kind: string, payload: unknown): Promise<unknown>;
  copyTextAndImage?(text: string, imageUrl: string): Promise<unknown>;
  copyRichText?(text: string, html: string): Promise<unknown>;
  subscribe(listener: (event: unknown) => void): () => void;
  safeArea?: unknown;
  servers?: unknown;
}

export interface NativeShell {
  handshake: NativeShellHandshake;
  safeArea(): SafeAreaInsets;
  servers(): readonly BridgeServer[] | null;
  has(capability: NativeCapability): boolean;
  post(message: unknown): void;
  request(kind: string, payload: unknown): Promise<unknown>;
  copyTextAndImage?(text: string, imageUrl: string): Promise<unknown>;
  copyRichText?(text: string, html: string): Promise<unknown>;
  subscribe(listener: (event: ShellToPageEvent) => void): () => void;
}

function readBridgeGlobal(): NativeBridgeGlobal | null {
  if (typeof window === "undefined") return null;
  const root = (window as unknown as Record<string, unknown>)[
    NATIVE_BRIDGE_GLOBAL
  ];
  if (typeof root !== "object" || root === null) return null;
  const native = (root as Record<string, unknown>).native;
  if (typeof native !== "object" || native === null) return null;
  const candidate = native as Partial<NativeBridgeGlobal>;
  if (
    typeof candidate.post !== "function" ||
    typeof candidate.request !== "function" ||
    typeof candidate.subscribe !== "function"
  ) {
    return null;
  }
  return native as NativeBridgeGlobal;
}

function pickHandshakeFields(bridge: NativeBridgeGlobal): unknown {
  const source = bridge as unknown as Record<string, unknown>;
  return {
    bridgeVersion: source.bridgeVersion,
    appVersion: source.appVersion,
    androidVersionCode: source.androidVersionCode,
    platform: source.platform,
    profileMode: source.profileMode,
    secureContext: source.secureContext,
    safeArea: source.safeArea,
    capabilities: source.capabilities,
    nativeDownloads: source.nativeDownloads,
    deviceAccess: source.deviceAccess,
  };
}

function buildNativeShell(): NativeShell | null {
  const bridge = readBridgeGlobal();
  if (bridge === null) return null;
  const handshake = parseNativeShellHandshake(pickHandshakeFields(bridge));
  if (handshake === null) return null;
  if (!isBridgeUsable(compareBridgeVersions(handshake.bridgeVersion))) {
    return null;
  }
  const capabilities = new Set<NativeCapability>(handshake.capabilities);
  return {
    handshake,
    safeArea: () => {
      const live = safeAreaInsetsSchema.safeParse(bridge.safeArea);
      return live.success ? live.data : handshake.safeArea;
    },
    servers: () => parseBridgeServers(bridge.servers),
    has: (capability) => capabilities.has(capability),
    post: (message) => bridge.post(message),
    request: (kind, payload) => bridge.request(kind, payload),
    copyRichText:
      typeof bridge.copyRichText === "function"
        ? bridge.copyRichText.bind(bridge)
        : undefined,
    copyTextAndImage:
      typeof bridge.copyTextAndImage === "function"
        ? bridge.copyTextAndImage.bind(bridge)
        : undefined,
    subscribe: (listener) =>
      bridge.subscribe((event) => {
        const parsed = parseShellToPageEvent(event);
        if (parsed !== null) listener(parsed);
      }),
  };
}

let cached: NativeShell | null | undefined;

export function getNativeShell(): NativeShell | null {
  if (cached === undefined) cached = buildNativeShell();
  return cached;
}

export function resetNativeShellForTests(): void {
  cached = undefined;
}

export function isInsideNativeShell(): boolean {
  return getNativeShell() !== null;
}

export function shellOpenExternal(url: string): boolean {
  const shell = getNativeShell();
  if (shell === null || !shell.has("open-external")) return false;
  shell.post({ type: "open-external", url });
  return true;
}

export function shellOpenNative(screen: NativeScreen): boolean {
  const shell = getNativeShell();
  if (shell === null || !shell.has("open-native")) return false;
  shell.post({ type: "open-native", screen });
  return true;
}

export function canOpenNativeScreen(): boolean {
  const shell = getNativeShell();
  return shell !== null && shell.has("open-native");
}

export function shellReportReady(path: string): void {
  getNativeShell()?.post({ type: "ready", path });
}

export function shellReportCapabilities(
  capabilities: readonly PageCapability[],
): void {
  getNativeShell()?.post({ type: "capabilities", capabilities });
}

export function shellReportPath(title: string, path: string): void {
  getNativeShell()?.post({ type: "title", title, path });
}

export function shellSetBadge(count: number): void {
  const shell = getNativeShell();
  if (shell === null || !shell.has("badge")) return;
  shell.post({ type: "badge", count });
}

export function shellSupportsGlassChrome(): boolean {
  const shell = getNativeShell();
  return shell !== null && shell.has("glass-chrome");
}

export function shellPublishChrome(snapshot: ChromeSnapshot): boolean {
  const shell = getNativeShell();
  if (shell === null || !shell.has("glass-chrome")) return false;
  shell.post({ type: "chrome", snapshot });
  return true;
}

let nextActionSheetId = 0;

export function shellPresentActionSheet(
  sheet: Omit<ActionSheet, "id">,
): Promise<string | null> | null {
  const shell = getNativeShell();
  if (shell === null || !shell.has("glass-chrome")) return null;
  const id = `sheet-${String(nextActionSheetId++)}`;
  return new Promise((resolve) => {
    const unsubscribe = shell.subscribe((event) => {
      if (event.type !== "action-sheet-result" || event.id !== id) return;
      unsubscribe();
      resolve(event.entryId);
    });
    shell.post({ type: "action-sheet", sheet: { ...sheet, id } });
  });
}
