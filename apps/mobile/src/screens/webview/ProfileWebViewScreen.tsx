import {
  MOBILE_BRIDGE_VERSION,
  buildBridgeInjectionScript,
  type ActionSheet,
  type ChromeSnapshot,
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
  resolveTopLevelNavigation,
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
import {
  presentActionSheet,
  settleActionSheet,
  type VisibleActionSheet,
} from "./action-sheet-presence";
import {
  NATIVE_GLASS_CHROME_SUPPORTED,
  NativeChromeOverlay,
} from "./NativeChromeOverlay";
import { getActiveProfileConnector } from "@/app-shell/connector";
import {
  SHELL_NATIVE_DOWNLOADS_SUPPORTED,
  useShellFileSaver,
} from "./useShellFileSaver";

const APP_VERSION =
  nativeApplicationVersion ?? String(Constants.expoConfig?.version ?? "0.0.0");
const ANDROID_VERSION_CODE = Number(nativeBuildVersion);

const IDLE_SESSION = { status: "idle" } as const;

const adoptionFetch = createMobileFetch((input, init) => fetch(input, init));

interface NativeOverlayState {
  page: string | null;
  chrome: ChromeSnapshot | null;
  actionSheet: ActionSheet | null;
}

const EMPTY_OVERLAY: NativeOverlayState = {
  page: null,
  chrome: null,
  actionSheet: null,
};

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
  const session = connection?.session ?? IDLE_SESSION;
  const webViewRef = useRef<WebView>(null);
  const canGoBack = useRef(false);
  const pageNavigates = useRef(false);
  const [load, setLoad] = useState<ShellLoadPhase>({ kind: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [overlay, setOverlay] = useState<NativeOverlayState>(EMPTY_OVERLAY);
  const visibleSheet = useRef<VisibleActionSheet | null>(null);
  const [visited, setVisited] = useState<{
    scope: string;
    path: string;
  } | null>(null);

  const loadScope =
    profile === null ? null : `${profile.id}#${profile.serverUrl}`;
  const pageKey = `${loadScope}#${reloadKey}`;
  const { chrome, actionSheet } =
    overlay.page === pageKey ? overlay : EMPTY_OVERLAY;
  const clearOverlay = () => {
    visibleSheet.current = null;
    setOverlay(EMPTY_OVERLAY);
  };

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
    if (profile === null) return null;
    const path = resolveShellLoadPath({
      openPath,
      visitedPath:
        visited !== null && visited.scope === loadScope ? visited.path : null,
    });
    return buildShellUrl(profile.serverUrl, path);
  }, [loadScope, openPath, profile, visited]);

  const rememberPath = useCallback(
    (path: string) => {
      if (loadScope === null) return;
      setVisited((previous) =>
        previous !== null &&
        previous.scope === loadScope &&
        previous.path === path
          ? previous
          : { scope: loadScope, path },
      );
    },
    [loadScope],
  );

  const openDeviceSettings = useCallback(() => {
    router.push(settingsSectionHref("device"));
  }, [router]);

  const onFileDownload = useShellFileSaver();

  const voiceServerUrl =
    Platform.OS === "ios" && profile?.serverUrl.startsWith("https://")
      ? profile.serverUrl
      : null;
  const saveServerFile = (url: string) => {
    webViewRef.current?.injectJavaScript(
      `var link = document.createElement("a");link.href = ${JSON.stringify(url)};link.download = "";document.body.append(link);link.click();link.remove();true;`,
    );
  };

  const bridge = useShellBridge(webViewRef, profile?.serverUrl ?? null, {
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
    onChrome: (snapshot) => {
      setOverlay((previous) => {
        const current = previous.page === pageKey ? previous : EMPTY_OVERLAY;
        if (
          current.chrome !== null &&
          current.chrome.revision > snapshot.revision
        ) {
          return previous;
        }
        return { ...current, page: pageKey, chrome: snapshot };
      });
    },
    onActionSheet: (sheet) => {
      const { visible, displaced } = presentActionSheet(visibleSheet.current, {
        page: pageKey,
        id: sheet.id,
      });
      visibleSheet.current = visible;
      setOverlay((previous) => ({
        ...(previous.page === pageKey ? previous : EMPTY_OVERLAY),
        page: pageKey,
        actionSheet: sheet,
      }));
      if (displaced !== null) {
        bridge.send({
          type: "action-sheet-result",
          id: displaced,
          entryId: null,
        });
      }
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
    [connectProfileId],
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
  }, [load, session]);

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
        ...(NATIVE_GLASS_CHROME_SUPPORTED ? (["glass-chrome"] as const) : []),
      ],
      ...(profile.mode === "direct"
        ? { deviceAccess: profile.access === null ? "adopt" : "sign-in" }
        : {}),
      ...(SHELL_NATIVE_DOWNLOADS_SUPPORTED
        ? { nativeDownloads: true as const }
        : {}),
    };
  }, [profile, safeArea, sourceUrl, voiceServerUrl]);

  const retry = useCallback(() => {
    setLoad({ kind: "loading" });
    setReloadKey((value) => value + 1);
  }, []);

  const screen = resolveShellScreenState({
    storeReady: status === "ready",
    hasAnyProfile: profiles.length > 0,
    hasProfile: profile !== null && sourceUrl !== null,
    requiresSession: profile?.mode === "connect",
    session,
    load,
  });

  const showsFailure = revealsShellFailure(screen, profile?.mode === "connect");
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
          if (request.isTopFrame !== true) {
            if (
              request.isTopFrame === false &&
              allowsSubframeLoad(request.url, profile.serverUrl)
            ) {
              return true;
            }
            if (isShellNavigation(request.url, profile.serverUrl)) return true;
            if (isExternallyOpenable(request.url)) {
              void Linking.openURL(request.url).catch(() => undefined);
            }
            return false;
          }
          switch (resolveTopLevelNavigation(request.url, profile.serverUrl)) {
            case "load":
              return true;
            case "save":
              if (SHELL_NATIVE_DOWNLOADS_SUPPORTED) {
                saveServerFile(request.url);
              } else {
                void Linking.openURL(request.url).catch(() => undefined);
              }
              return false;
            case "external":
              void Linking.openURL(request.url).catch(() => undefined);
              return false;
            case "ignore":
              return false;
          }
        }}
        onFileDownload={
          SHELL_NATIVE_DOWNLOADS_SUPPORTED ? onFileDownload : undefined
        }
        onOpenWindow={
          !SHELL_NATIVE_DOWNLOADS_SUPPORTED
            ? undefined
            : (event) => {
                const { targetUrl } = event.nativeEvent;
                switch (resolveOpenWindowAction(targetUrl, profile.serverUrl)) {
                  case "save":
                    saveServerFile(targetUrl);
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
          clearOverlay();
        }}
        onNavigationStateChange={(state) => {
          canGoBack.current = state.canGoBack;
          const path = shellPathFromUrl(state.url, profile.serverUrl);
          if (path !== null) rememberPath(path);
        }}
        onLoadEnd={() =>
          setLoad((previous) =>
            previous.kind === "loading" ? { kind: "ready" } : previous,
          )
        }
        onError={(event) =>
          setLoad({
            kind: "failed",
            detail: event.nativeEvent.description || "Unknown error",
          })
        }
        onHttpError={(event) => {
          const { statusCode } = event.nativeEvent;
          if (statusCode >= 400)
            setLoad({ kind: "http-error", status: statusCode });
        }}
        onContentProcessDidTerminate={() => {
          bridge.resetVoice();
          clearOverlay();
          retry();
        }}
        onRenderProcessGone={retry}
      />
      <NativeChromeOverlay
        snapshot={chrome}
        actionSheet={actionSheet}
        onActivate={(revision, itemId, entryId) =>
          bridge.send({
            type: "chrome-activate",
            revision,
            itemId,
            ...(entryId === undefined ? {} : { entryId }),
          })
        }
        onActionSheetResult={(id, entryId) => {
          const { visible, report } = settleActionSheet(visibleSheet.current, {
            page: pageKey,
            id,
          });
          if (!report) return;
          visibleSheet.current = visible;
          setOverlay((previous) =>
            previous.actionSheet?.id === id
              ? { ...previous, actionSheet: null }
              : previous,
          );
          bridge.send({ type: "action-sheet-result", id, entryId });
        }}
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
