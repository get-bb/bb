import {
  MOBILE_BRIDGE_VERSION,
  buildBridgeInjectionScript,
  type NativeShellHandshake,
} from "@bb/mobile-bridge";
import Constants from "expo-constants";
import { nativeApplicationVersion, nativeBuildVersion } from "expo-application";
import CookieManager from "@react-native-cookies/cookies";
import {
  Redirect,
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import { AppState, BackHandler, Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebViewKeyboardFrame } from "./WebViewKeyboardFrame";
import { WebView, type WebViewProps } from "react-native-webview";
import { revealApp, useProfiles } from "@/app-shell";
import {
  getDeviceAccessStore,
  getDeviceAuthRegistry,
  nativeDeviceCrypto,
  nativeSessionCache,
} from "@/lib/native";
import { adoptDirectDevice } from "@/lib/profiles";
import { isConnectAnchorRoute } from "@/lib/routes";
import { describeThisDevice } from "@/lib/device-label";
import { createMobileFetch } from "@/lib/sdk/mobile-fetch";
import {
  allowsSubframeLoad,
  bridgeServersForProfiles,
  buildShellUrl,
  canSwitchToProfile,
  isExternallyOpenable,
  isShellNavigation,
  resolveOpenWindowAction,
  resolveShellLoadPath,
  resolveShellOpen,
  resolveShellScreenState,
  revealsShellFailure,
  SHELL_ORIGIN_WHITELIST,
  shellPathFromUrl,
  shouldReloadForSession,
  subscribeToShellCommands,
  type ShellLoadPhase,
} from "@/lib/shell";
import {
  addServerHref,
  firstParam,
  settingsSectionHref,
} from "@/screens/shell/hrefs";
import { useTheme } from "@/theme";
import { Button, EmptyStatePanel, Spinner, Text, toast } from "@/ui";
import { describeError } from "@/lib/describe-error";
import { Linking } from "react-native";
import { useShellBridge } from "./useShellBridge";
import { getActiveProfileConnector } from "@/app-shell/connector";
import {
  SHELL_NATIVE_DOWNLOADS_SUPPORTED,
  useShellFileSaver,
} from "./useShellFileSaver";

const APP_VERSION =
  nativeApplicationVersion ?? String(Constants.expoConfig?.version ?? "0.0.0");
const ANDROID_VERSION_CODE = Number(nativeBuildVersion);

const IDLE_SESSION = { status: "idle" } as const;
const LOADING_PHASE: ShellLoadPhase = { kind: "loading" };

const adoptionFetch = createMobileFetch((input, init) => fetch(input, init));

export function ProfileWebViewScreen() {
  const { tokens } = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ profileId?: string; path?: string }>();
  const {
    status,
    profiles,
    activeProfile,
    connection,
    setActiveProfile,
    updateProfile,
  } = useProfiles();

  const requestedProfileId = firstParam(params.profileId);
  const requestedPath = firstParam(params.path);

  const profile = activeProfile;
  const activeServerUrl =
    profile === null
      ? null
      : connection !== null && connection.profile.id === profile.id
        ? connection.client.serverUrl
        : profile.serverUrl;
  const usingConnectRoute =
    profile !== null &&
    activeServerUrl !== null &&
    isConnectAnchorRoute(profile, activeServerUrl);
  const session = connection?.session ?? IDLE_SESSION;
  const webViewRef = useRef<WebView>(null);
  const canGoBack = useRef(false);
  const pageNavigates = useRef(false);
  const loadScope =
    profile === null || activeServerUrl === null
      ? null
      : `${profile.id}#${activeServerUrl}`;
  const [loadState, setLoadState] = useState<{
    scope: string | null;
    phase: ShellLoadPhase;
  }>({ scope: null, phase: LOADING_PHASE });
  const load: ShellLoadPhase =
    loadState.scope === loadScope ? loadState.phase : LOADING_PHASE;
  const setLoad = useCallback(
    (next: ShellLoadPhase | ((previous: ShellLoadPhase) => ShellLoadPhase)) => {
      setLoadState((previous) => {
        const current =
          previous.scope === loadScope ? previous.phase : LOADING_PHASE;
        const phase = typeof next === "function" ? next(current) : next;
        return { scope: loadScope, phase };
      });
    },
    [loadScope],
  );
  const [reloadKey, setReloadKey] = useState(0);
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [visited, setVisited] = useState<{
    profileId: string;
    path: string;
  } | null>(null);

  useEffect(() => {
    canGoBack.current = false;
    pageNavigates.current = false;
  }, [loadScope, reloadKey]);

  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== "android") return;
      const subscription = BackHandler.addEventListener(
        "hardwareBackPress",
        () => {
          if (!canGoBack.current || webViewRef.current === null) return false;
          webViewRef.current.goBack();
          return true;
        },
      );
      return () => subscription.remove();
    }, []),
  );

  const sourceUrl = useMemo(() => {
    if (profile === null || activeServerUrl === null) return null;
    const path = resolveShellLoadPath({
      openPath,
      visitedPath:
        visited !== null && visited.profileId === profile.id
          ? visited.path
          : null,
    });
    return buildShellUrl(activeServerUrl, path);
  }, [activeServerUrl, openPath, profile, visited]);

  const rememberPath = useCallback(
    (path: string) => {
      if (profile === null) return;
      setVisited((previous) =>
        previous !== null &&
        previous.profileId === profile.id &&
        previous.path === path
          ? previous
          : { profileId: profile.id, path },
      );
    },
    [profile],
  );

  const openDeviceSettings = useCallback(() => {
    router.push(settingsSectionHref("device"));
  }, [router]);

  const onFileDownload = useShellFileSaver();

  const voiceServerUrl =
    Platform.OS === "ios" && activeServerUrl?.startsWith("https://")
      ? activeServerUrl
      : null;
  const bridge = useShellBridge(webViewRef, {
    voiceServerUrl,
    onReady: (path) => {
      setLoad({ kind: "ready" });
      setOpenPath(null);
      revealApp();
      rememberPath(path);
    },
    onPath: rememberPath,
    onCapabilities: (capabilities) => {
      pageNavigates.current = capabilities.includes("navigate");
    },
    onOpenNative: (screen) => {
      if (screen === "device-settings") openDeviceSettings();
      if (screen === "add-server") router.push("/settings/servers/add");
    },
    onRenewSession: () => getActiveProfileConnector().renewBrowserSession(),
    onAdoptDevice: async (code) => {
      if (profile?.mode !== "direct" || profile.access !== null) return false;
      const device = await adoptDirectDevice({
        serverUrl: profile.serverUrl,
        code,
        label: `bb mobile on ${describeThisDevice()}`,
        crypto: nativeDeviceCrypto,
        fetchImpl: adoptionFetch,
        store: getDeviceAccessStore(),
      });
      if (device === null) return false;
      const access = { credentialId: device.credentialId };
      await getDeviceAuthRegistry().forProfile({ ...profile, access });
      await updateProfile(profile.id, { access });
      return true;
    },
    onSwitchServer: (id) => {
      if (!canSwitchToProfile(profiles, activeProfile?.id ?? null, id)) return;
      router.setParams({ profileId: undefined, path: undefined });
      setActiveProfile(id).catch((error: unknown) => {
        toast.error("Could not switch server", {
          description: describeError(error),
        });
      });
    },
  });

  const openRequest = useEffectEvent(
    (profileId: string | undefined, path: string | undefined) => {
      const switchingProfile =
        profileId !== undefined &&
        profileId !== activeProfile?.id &&
        profiles.some((candidate) => candidate.id === profileId);
      if (switchingProfile) void setActiveProfile(profileId);
      if (path === undefined || path.length === 0) return;
      const action = resolveShellOpen({
        switchingProfile,
        load,
        pageNavigates: pageNavigates.current,
      });
      if (action === "navigate") {
        bridge.send({ type: "navigate", path });
        rememberPath(path);
        return;
      }
      setOpenPath(path);
      if (switchingProfile) return;
      setLoad({ kind: "loading" });
      setReloadKey((value) => value + 1);
    },
  );

  useEffect(() => {
    if (status !== "ready") return;
    if (requestedProfileId === undefined && requestedPath === undefined) {
      return;
    }
    router.setParams({ profileId: undefined, path: undefined });
    openRequest(requestedProfileId, requestedPath);
  }, [requestedPath, requestedProfileId, router, status]);

  const servers = useMemo(
    () => bridgeServersForProfiles(profiles, activeProfile?.id ?? null),
    [activeProfile?.id, profiles],
  );
  const hasSentServers = useRef(false);
  useEffect(() => {
    if (!hasSentServers.current) {
      hasSentServers.current = true;
      return;
    }
    bridge.send({ type: "servers", servers });
  }, [bridge, servers]);

  const connectProfileId = profile?.mode === "connect" ? profile.id : null;
  useEffect(
    () =>
      subscribeToShellCommands((command) => {
        if (command.kind === "clear-website-data") {
          webViewRef.current?.clearCache(true);
          void CookieManager.clearAll(false);
          void CookieManager.clearAll(true);
          if (connectProfileId !== null) {
            void nativeSessionCache.clear(connectProfileId);
          }
        }
        setLoad({ kind: "loading" });
        setReloadKey((value) => value + 1);
      }),
    [connectProfileId, setLoad],
  );

  const safeArea = useMemo(
    () => ({
      top: insets.top,
      right: insets.right,
      bottom: insets.bottom,
      left: insets.left,
    }),
    [insets.bottom, insets.left, insets.right, insets.top],
  );
  const hasSentHandshake = useRef(false);
  useEffect(() => {
    if (!hasSentHandshake.current) {
      hasSentHandshake.current = true;
      return;
    }
    bridge.send({ type: "safe-area", safeArea });
  }, [bridge, safeArea]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") bridge.send({ type: "resume" });
    });
    return () => subscription.remove();
  }, [bridge]);

  const previousSession = useRef(session);
  useEffect(() => {
    if (
      shouldReloadForSession(previousSession.current, session, Date.now(), load)
    ) {
      setReloadKey((value) => value + 1);
      setLoad({ kind: "loading" });
    }
    previousSession.current = session;
  }, [load, session, setLoad]);

  const handshake = useMemo<NativeShellHandshake | null>(() => {
    if (profile === null || sourceUrl === null) return null;
    return {
      bridgeVersion: MOBILE_BRIDGE_VERSION,
      appVersion: APP_VERSION,
      ...(Platform.OS === "android" &&
      Number.isSafeInteger(ANDROID_VERSION_CODE) &&
      ANDROID_VERSION_CODE > 0
        ? { androidVersionCode: ANDROID_VERSION_CODE }
        : {}),
      platform: Platform.OS === "android" ? "android" : "ios",
      profileMode: profile.mode,
      secureContext: sourceUrl.startsWith("https://"),
      safeArea,
      capabilities: [
        "haptic",
        "badge",
        "share",
        "open-external",
        "safe-area",
        "open-native",
        ...(voiceServerUrl ? (["voice-recording"] as const) : []),
      ],
      ...(!usingConnectRoute
        ? {
            deviceAccess:
              profile.mode === "direct" && profile.access === null
                ? ("adopt" as const)
                : ("sign-in" as const),
          }
        : {}),
      ...(SHELL_NATIVE_DOWNLOADS_SUPPORTED
        ? { nativeDownloads: true as const }
        : {}),
    };
  }, [profile, safeArea, sourceUrl, usingConnectRoute, voiceServerUrl]);

  const retry = useCallback(() => {
    setLoad({ kind: "loading" });
    setReloadKey((value) => value + 1);
    void getActiveProfileConnector().recheckRoutes();
  }, [setLoad]);

  const screen = resolveShellScreenState({
    storeReady: status === "ready",
    hasAnyProfile: profiles.length > 0,
    hasProfile: profile !== null && sourceUrl !== null,
    requiresSession: usingConnectRoute,
    session,
    load,
  });

  const showsFailure = revealsShellFailure(screen, usingConnectRoute);
  useEffect(() => {
    if (showsFailure) revealApp();
  }, [showsFailure]);

  if (screen.kind === "no-profile") {
    return <Redirect href="/settings/servers/add" />;
  }

  if (screen.kind === "loading") {
    return (
      <View
        className="flex-1 items-center justify-center gap-3"
        testID="shell-loading"
      >
        <Spinner />
        <Text className="text-sm text-muted-foreground">{screen.message}</Text>
      </View>
    );
  }

  if (screen.kind === "error") {
    return (
      <View className="flex-1 justify-center p-6" testID="shell-error">
        <EmptyStatePanel>
          <View className="items-center gap-3">
            <Text className="text-center text-base font-semibold">
              {screen.title}
            </Text>
            <Text className="text-center text-sm text-muted-foreground">
              {screen.detail}
            </Text>
            {screen.action === "retry" ? (
              <Button testID="shell-retry" onPress={retry}>
                Try again
              </Button>
            ) : null}
            {screen.action === "re-pair" ? (
              <Button
                testID="shell-repair"
                onPress={() =>
                  router.push(
                    profile === null
                      ? "/settings/servers"
                      : profile.mode === "direct"
                        ? addServerHref({ profileId: profile.id })
                        : `/connect?profileId=${encodeURIComponent(profile.id)}`,
                  )
                }
              >
                Pair again
              </Button>
            ) : null}
            <Button
              variant="ghost"
              testID="shell-device-settings"
              onPress={openDeviceSettings}
            >
              Device settings
            </Button>
          </View>
        </EmptyStatePanel>
      </View>
    );
  }

  if (
    profile === null ||
    activeServerUrl === null ||
    loadScope === null ||
    sourceUrl === null ||
    handshake === null
  ) {
    return null;
  }

  return (
    <WebViewKeyboardFrame
      style={{ flex: 1, backgroundColor: tokens.background }}
      testID="shell-webview"
    >
      <ShellWebView
        key={`${loadScope}#${reloadKey}`}
        ref={webViewRef}
        initialUrl={sourceUrl}
        style={{ backgroundColor: tokens.background }}
        originWhitelist={SHELL_ORIGIN_WHITELIST}
        sharedCookiesEnabled
        javaScriptEnabled
        domStorageEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        mediaCapturePermissionGrantType="grant"
        hideKeyboardAccessoryView
        allowsBackForwardNavigationGestures={false}
        bounces={false}
        setBuiltInZoomControls={false}
        pullToRefreshEnabled={false}
        automaticallyAdjustContentInsets={false}
        contentInsetAdjustmentBehavior="never"
        webviewDebuggingEnabled={__DEV__}
        injectedJavaScript={
          Platform.OS === "ios"
            ? `(function () {
                const viewport = document.querySelector('meta[name="viewport"]');
                if (viewport) viewport.content += ", maximum-scale=1, user-scalable=no";
              })(); true;`
            : undefined
        }
        injectedJavaScriptBeforeContentLoaded={buildBridgeInjectionScript(
          handshake,
          servers,
        )}
        onMessage={(event) => {
          canGoBack.current = event.nativeEvent.canGoBack;
          bridge.onMessage(event);
        }}
        onShouldStartLoadWithRequest={(request) => {
          if (
            request.isTopFrame === false &&
            allowsSubframeLoad(request.url, activeServerUrl)
          ) {
            return true;
          }
          if (isShellNavigation(request.url, activeServerUrl)) return true;
          if (isExternallyOpenable(request.url)) {
            void Linking.openURL(request.url).catch(() => undefined);
          }
          return false;
        }}
        onFileDownload={
          SHELL_NATIVE_DOWNLOADS_SUPPORTED ? onFileDownload : undefined
        }
        onOpenWindow={
          !SHELL_NATIVE_DOWNLOADS_SUPPORTED
            ? undefined
            : (event) => {
                const { targetUrl } = event.nativeEvent;
                switch (resolveOpenWindowAction(targetUrl, activeServerUrl)) {
                  case "save":
                    webViewRef.current?.injectJavaScript(
                      `var link = document.createElement("a");link.href = ${JSON.stringify(targetUrl)};link.download = "";document.body.append(link);link.click();link.remove();true;`,
                    );
                    return;
                  case "navigate":
                    webViewRef.current?.injectJavaScript(
                      `window.location.assign(${JSON.stringify(targetUrl)});true;`,
                    );
                    return;
                  case "external":
                    void Linking.openURL(targetUrl).catch(() => undefined);
                    return;
                  case "ignore":
                    return;
                }
              }
        }
        onLoadStart={() => {
          pageNavigates.current = false;
          bridge.resetVoice();
        }}
        onNavigationStateChange={(state) => {
          canGoBack.current = state.canGoBack;
          const path = shellPathFromUrl(state.url, activeServerUrl);
          if (path !== null) rememberPath(path);
        }}
        onLoadEnd={() =>
          setLoad((previous) =>
            previous.kind === "loading" ? { kind: "ready" } : previous,
          )
        }
        onError={(event) => {
          getActiveProfileConnector().reportLoadFailure();
          setLoad({
            kind: "failed",
            detail: event.nativeEvent.description || "Unknown error",
          });
        }}
        onHttpError={(event) => {
          const { statusCode } = event.nativeEvent;
          if (statusCode >= 400)
            setLoad({ kind: "http-error", status: statusCode });
        }}
        onContentProcessDidTerminate={() => {
          bridge.resetVoice();
          retry();
        }}
        onRenderProcessGone={retry}
      />
      {screen.serverErrorStatus !== null ? (
        <View
          pointerEvents="box-none"
          className="absolute inset-x-0 bottom-0 items-center"
          style={{ paddingBottom: insets.bottom + 16 }}
          testID="shell-server-error"
        >
          <Button
            variant="outline"
            icon="Settings"
            testID="shell-server-error-device-settings"
            onPress={openDeviceSettings}
          >
            Device settings
          </Button>
        </View>
      ) : null}
    </WebViewKeyboardFrame>
  );
}

type ShellWebViewProps = Omit<WebViewProps, "source"> & {
  initialUrl: string;
  ref: Ref<WebView>;
};

function ShellWebView({ initialUrl, ref, ...props }: ShellWebViewProps) {
  const [source] = useState(() => ({ uri: initialUrl }));
  return <WebView {...props} ref={ref} source={source} />;
}
