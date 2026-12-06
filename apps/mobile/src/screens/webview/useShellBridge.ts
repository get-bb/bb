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
import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { Linking, Platform, Share } from "react-native";
import type { WebView, WebViewMessageEvent } from "react-native-webview";
import { describeError } from "@/lib/describe-error";
import { haptic } from "@/lib/haptics";
import { buildBridgeSharePayload, isExternallyOpenable } from "@/lib/shell";
import { updateAppBadgeCount } from "@/notifications/AppBadgeSync";
import { receivePageMessage } from "./receive-page-message";

export interface ShellBridgeCallbacks {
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
  onMessage(event: WebViewMessageEvent): void;
  send(event: ShellToPageEvent): void;
}

export function useShellBridge(
  webViewRef: React.RefObject<WebView | null>,
  serverUrl: string | null,
  callbacks: ShellBridgeCallbacks,
): ShellBridge {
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
    async (message: PageToShellMessage): Promise<void> => {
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
    [respond],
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
      void handle(parsed.message);
    },
    [handle, send, serverUrl],
  );

  return useMemo(() => ({ onMessage, send }), [onMessage, send]);
}
