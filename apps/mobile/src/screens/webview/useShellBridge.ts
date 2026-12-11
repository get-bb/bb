import { openApplicationUrl } from "@/lib/shell/application-url";
import {
  buildBridgeEventScript,
  type ActionSheet,
  type BridgeResponse,
  type ChromeSnapshot,
  type NativeScreen,
  type PageCapability,
  type PageToShellMessage,
  type ShellToPageEvent,
} from "@bb/mobile-bridge";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { Linking, Platform, Share } from "react-native";
import type { WebView, WebViewMessageEvent } from "react-native-webview";
import { describeError } from "@/lib/describe-error";
import { haptic } from "@/lib/haptics";
import {
  buildBridgeSharePayload,
  isExternallyOpenable,
  isShellNavigation,
} from "@/lib/shell";
import { updateAppBadgeCount } from "@/notifications/AppBadgeSync";
import { ShellVoiceRecorder } from "@/lib/shell/voice-recorder";
import { receivePageMessage } from "./receive-page-message";

export interface ShellBridgeCallbacks {
  voiceServerUrl: string | null;
  onReady(path: string): void;
  onPath(path: string): void;
  onCapabilities(capabilities: readonly PageCapability[]): void;
  onOpenNative(screen: NativeScreen): void;
  onSwitchServer(id: string): void;
  onChrome(snapshot: ChromeSnapshot): void;
  onActionSheet(sheet: ActionSheet): void;
  onRenewSession(): Promise<boolean>;
  onAdoptDevice(code: string): Promise<boolean>;
}

export interface ShellBridge {
  resetVoice(): void;
  onMessage(event: WebViewMessageEvent): void;
  send(event: ShellToPageEvent): void;
}

export function useShellBridge(
  webViewRef: React.RefObject<WebView | null>,
  serverUrl: string | null,
  callbacks: ShellBridgeCallbacks,
): ShellBridge {
  const voice = useMemo(() => new ShellVoiceRecorder(), []);
  const voicePage = useRef(0);
  const resetVoice = useCallback(() => {
    voicePage.current++;
    void voice.finish("discard").catch((error: unknown) => {
      console.warn("Could not discard voice recording", describeError(error));
    });
  }, [voice]);
  useEffect(() => resetVoice, [resetVoice, callbacks.voiceServerUrl]);
  const callbacksRef = useRef(callbacks);
  useLayoutEffect(() => {
    callbacksRef.current = callbacks;
  });

  const send = useCallback(
    (event: ShellToPageEvent) => {
      webViewRef.current?.injectJavaScript(buildBridgeEventScript(event));
    },
    [webViewRef],
  );

  const respond = useCallback(
    (id: string, response: BridgeResponse) => {
      send({ type: "response", id, response });
    },
    [send],
  );

  const handle = useCallback(
    async (message: PageToShellMessage, url: string): Promise<void> => {
      switch (message.type) {
        case "ready":
          callbacksRef.current.onReady(message.path);
          return;
        case "title":
          callbacksRef.current.onPath(message.path);
          return;
        case "capabilities":
          callbacksRef.current.onCapabilities(message.capabilities);
          return;
        case "haptic":
          haptic(message.kind);
          return;
        case "badge":
          updateAppBadgeCount(message.count);
          return;
        case "open-native":
          callbacksRef.current.onOpenNative(message.screen);
          return;
        case "switch-server":
          callbacksRef.current.onSwitchServer(message.id);
          return;
        case "chrome":
          callbacksRef.current.onChrome(message.snapshot);
          return;
        case "action-sheet":
          callbacksRef.current.onActionSheet(message.sheet);
          return;
        case "open-external": {
          if (!isExternallyOpenable(message.url)) return;
          await Linking.openURL(message.url).catch(() => undefined);
          return;
        }
        case "request": {
          if (message.request.kind === "open-application") {
            try {
              await openApplicationUrl(message.request.payload.url);
              respond(message.id, { ok: true, result: null });
            } catch (error) {
              respond(message.id, { ok: false, error: describeError(error) });
            }
            return;
          }
          if (message.request.kind === "renew-session") {
            try {
              const renewed = await callbacksRef.current.onRenewSession();
              respond(message.id, { ok: true, result: { renewed } });
            } catch (error) {
              respond(message.id, { ok: false, error: describeError(error) });
            }
            return;
          }
          if (message.request.kind === "adopt-device") {
            try {
              const adopted = await callbacksRef.current.onAdoptDevice(
                message.request.payload.code,
              );
              respond(message.id, { ok: true, result: { adopted } });
            } catch (error) {
              respond(message.id, { ok: false, error: describeError(error) });
            }
            return;
          }
          if (message.request.kind === "voice-recording") {
            const { voiceServerUrl } = callbacksRef.current;
            if (!voiceServerUrl || !isShellNavigation(url, voiceServerUrl)) {
              respond(message.id, {
                ok: false,
                error: "Voice recording isn't available on this page",
              });
              return;
            }
            const page = voicePage.current;
            let response: BridgeResponse;
            try {
              const { action } = message.request.payload;
              const result =
                action === "start"
                  ? await voice.start((level) =>
                      send({ type: "voice-level", level }),
                    )
                  : await voice.finish(action);
              response = { ok: true, result: result ?? null };
            } catch (error) {
              response = { ok: false, error: describeError(error) };
            }
            if (voicePage.current === page) respond(message.id, response);
            return;
          }
          if (message.request.kind === "share") {
            const payload = buildBridgeSharePayload(
              Platform.OS,
              message.request.payload,
            );
            try {
              const result = await Share.share(
                payload.content,
                payload.options,
              );
              respond(message.id, {
                ok: true,
                result: { shared: result.action !== Share.dismissedAction },
              });
            } catch (error) {
              respond(message.id, {
                ok: false,
                error: describeError(error),
              });
            }
          }
          return;
        }
      }
    },
    [respond, send, voice],
  );

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      const parsed = receivePageMessage(event.nativeEvent, serverUrl);
      if (!parsed.ok && "refused" in parsed) {
        const refused = parsed.refused;
        if (refused.type === "chrome") {
          callbacksRef.current.onChrome({ ...refused.snapshot, items: [] });
        } else if (refused.type === "action-sheet") {
          send({
            type: "action-sheet-result",
            id: refused.sheet.id,
            entryId: null,
          });
        }
      }
      if (!parsed.ok) {
        if (__DEV__)
          console.warn("shell bridge dropped a message", parsed.reason);
        return;
      }
      if (__DEV__) console.log("shell bridge", JSON.stringify(parsed.message));
      void handle(parsed.message, event.nativeEvent.url);
    },
    [handle, send, serverUrl],
  );

  return useMemo(
    () => ({ onMessage, send, resetVoice }),
    [onMessage, send, resetVoice],
  );
}
