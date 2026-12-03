import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WebView, WebViewMessageEvent } from "react-native-webview";
import { useShellBridge, type ShellBridgeCallbacks } from "./useShellBridge";

const voice = vi.hoisted(() => ({ start: vi.fn(), finish: vi.fn() }));

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useCallback: <T>(callback: T) => callback,
    useEffect: () => {},
    useLayoutEffect: () => {},
    useMemo: <T>(factory: () => T) => factory(),
    useRef: <T>(current: T) => ({ current }),
  };
});
vi.mock("react-native", () => ({
  Linking: { openURL: vi.fn() },
  Platform: { OS: "ios" },
  Share: { share: vi.fn() },
}));
vi.mock("@/lib/haptics", () => ({ haptic: vi.fn() }));
vi.mock("@/notifications/AppBadgeSync", () => ({
  updateAppBadgeCount: vi.fn(),
}));
vi.mock("@/lib/shell/application-url", () => ({
  openApplicationUrl: vi.fn(),
}));
vi.mock("@/lib/shell/voice-recorder", () => ({
  ShellVoiceRecorder: class {
    start = voice.start;
    finish = voice.finish;
  },
}));

const SERVER_URL = "https://bb.example.test";

function bridgeInputs() {
  const injectJavaScript = vi.fn();
  const webViewRef = {
    current: { injectJavaScript } as unknown as WebView,
  };
  const callbacks: ShellBridgeCallbacks = {
    voiceServerUrl: SERVER_URL,
    onReady: vi.fn(),
    onPath: vi.fn(),
    onCapabilities: vi.fn(),
    onOpenNative: vi.fn(),
    onSwitchServer: vi.fn(),
    onChrome: vi.fn(),
    onActionSheet: vi.fn(),
    onRenewSession: vi.fn(),
    onAdoptDevice: vi.fn(),
  };
  return { injectJavaScript, webViewRef, callbacks };
}

async function startRecording(
  bridge: ReturnType<typeof useShellBridge>,
  injectJavaScript: ReturnType<typeof vi.fn>,
  url: string,
) {
  bridge.onMessage({
    nativeEvent: {
      url,
      data: JSON.stringify({
        type: "request",
        id: "r1",
        request: { kind: "voice-recording", payload: { action: "start" } },
      }),
    },
  } as WebViewMessageEvent);
  await vi.waitFor(() => expect(injectJavaScript).toHaveBeenCalled());
  return injectJavaScript.mock.calls.map(([script]) => String(script));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.stubGlobal("__DEV__", false);
  vi.clearAllMocks();
  voice.start.mockResolvedValue(undefined);
});

it("answers a recording request from another page with an error instead of leaving it waiting", async () => {
  const { injectJavaScript, webViewRef, callbacks } = bridgeInputs();
  const bridge = useShellBridge(webViewRef, SERVER_URL, callbacks);
  const scripts = await startRecording(
    bridge,
    injectJavaScript,
    "https://elsewhere.example.test/thread",
  );
  expect(voice.start).not.toHaveBeenCalled();
  expect(scripts).toHaveLength(1);
  expect(scripts[0]).toContain('"ok":false');
  expect(scripts[0]).toContain("Voice recording isn't available on this page");
});

it("starts recording for the configured server's page", async () => {
  const { injectJavaScript, webViewRef, callbacks } = bridgeInputs();
  const bridge = useShellBridge(webViewRef, SERVER_URL, callbacks);
  const scripts = await startRecording(
    bridge,
    injectJavaScript,
    `${SERVER_URL}/thread`,
  );
  expect(voice.start).toHaveBeenCalledOnce();
  expect(scripts.at(-1)).toContain('"ok":true');
});
