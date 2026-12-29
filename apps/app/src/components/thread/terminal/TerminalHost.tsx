import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { resolveHostPath } from "@bb/domain";
import type { TerminalSession } from "@bb/server-contract";
import type { ExperimentalTerminalRendererProps } from "@get-bb/plugin-sdk";
import {
  useAppCommandHandler,
  useAppCommandKeyDispatch,
  useAppCommandRunner,
} from "@/components/commands/AppCommandProvider";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { RequiredPluginNotice } from "@/components/plugin/RequiredPluginNotice";
import type { MarkdownPreviewLinkHandler } from "@/components/ui/markdown-link";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { useAppNavigationHost } from "@/lib/app-navigation-host";
import type { PluginTerminalRendererSlot } from "@/lib/plugin-slots";
import { getNativeShell } from "@/lib/native-shell/native-shell";
import { openUrlInExternalBrowser } from "@/lib/url-open-routing";
import { useTerminalAppearance } from "./terminal-appearance";
import {
  connectTerminal,
  type TerminalConnection,
} from "./terminal-connection";
import { useTerminalRendererReplacement } from "./terminal-renderer";

const TERMINAL_RENDERER_SLOT_KIND = "terminalRenderer";
export const TERMINALS_PLUGIN_ID = "bb--terminals";

interface TerminalHostProps {
  autoFocus: boolean;
  isPanelOpen: boolean;
  onAutoFocusHandled?: () => void;
  onOpenLink?: MarkdownPreviewLinkHandler;
  onSelectionAddToChat?: (text: string) => void;
  onSessionChange?: (session: TerminalSession) => void;
  onTitleChange?: (title: string) => void;
  session: TerminalSession;
}

function tapFeedback(): void {
  const shell = getNativeShell();
  if (shell?.has("haptic")) shell.post({ type: "haptic", kind: "selection" });
}

function terminalKey(slot: PluginTerminalRendererSlot): string {
  return `${slot.pluginId}/${slot.id}/${slot.generation}`;
}

export function TerminalMissing() {
  return (
    <RequiredPluginNotice
      pluginId={TERMINALS_PLUGIN_ID}
      part="terminal"
      className="p-4"
    />
  );
}

function TerminalRenderer({
  slot,
  fallback,
  rendererProps,
}: {
  slot: PluginTerminalRendererSlot;
  fallback: PluginTerminalRendererSlot | null;
  rendererProps: ExperimentalTerminalRendererProps;
}) {
  const Renderer = slot.component;
  return (
    <PluginSlotMount
      pluginId={slot.pluginId}
      slotKind={TERMINAL_RENDERER_SLOT_KIND}
      slotId={slot.id}
      crashFallback={
        fallback === null ? (
          <TerminalMissing />
        ) : (
          <TerminalRenderer
            key={terminalKey(fallback)}
            slot={fallback}
            fallback={null}
            rendererProps={rendererProps}
          />
        )
      }
    >
      <Renderer {...rendererProps} />
    </PluginSlotMount>
  );
}

export function TerminalHost(props: TerminalHostProps) {
  const { autoFocus, isPanelOpen, onSelectionAddToChat, session } = props;
  const replacement = useTerminalRendererReplacement();
  const appearance = useTerminalAppearance();
  const copyOnSelect =
    useSystemConfig().data?.generalSettings.terminalCopyOnSelect === true;
  const navigation = useAppNavigationHost();
  const commandRunner = useAppCommandRunner();
  const dispatchAppCommandKey = useAppCommandKeyDispatch();
  const viewRef = useRef<HTMLDivElement | null>(null);
  const connectionRef = useRef<TerminalConnection | null>(null);
  const [find, setFind] = useState({ sessionId: session.id, request: 0 });
  const findRequest = find.sessionId === session.id ? find.request : 0;

  const latest = { props, navigation, dispatchAppCommandKey };
  const latestRef = useRef(latest);
  useLayoutEffect(() => {
    latestRef.current = latest;
  });

  useEffect(() => {
    connectionRef.current?.noticeSession(session);
  }, [session]);

  useAppCommandHandler(
    "terminal.find",
    () => {
      setFind({ sessionId: session.id, request: findRequest + 1 });
      return true;
    },
    0,
    isPanelOpen,
    ({ target }) =>
      target === null ||
      (target instanceof Node && viewRef.current?.contains(target) === true),
  );

  const connect = useCallback<ExperimentalTerminalRendererProps["connect"]>(
    (options) => {
      const connection = connectTerminal({
        getSession: () => latestRef.current.props.session,
        onSessionChange: (next) =>
          latestRef.current.props.onSessionChange?.(next),
        options,
      });
      connectionRef.current = connection;
      return connection;
    },
    [],
  );
  const dispatchKey = useCallback(
    (event: globalThis.KeyboardEvent) =>
      latestRef.current.dispatchAppCommandKey(event),
    [],
  );
  const openUrl = useCallback((url: string) => {
    const { props, navigation } = latestRef.current;
    const opened =
      props.onOpenLink?.({ href: url }) ?? navigation.openUrl({ url });
    if (!opened) openUrlInExternalBrowser(url);
  }, []);
  const openFile = useCallback<ExperimentalTerminalRendererProps["openFile"]>(
    ({ path, cwd, line, column }) => {
      const { navigation, props } = latestRef.current;
      const { hostId, initialCwd } = props.session;
      const resolved = resolveHostPath({ rootPath: cwd ?? initialCwd, path });
      if (resolved === null) return;
      navigation.openFilePreview({
        target: { kind: "host", hostId, path: resolved },
        location:
          line === undefined
            ? null
            : { kind: "line", line, column: column ?? null },
      });
    },
    [],
  );
  const onAutoFocusHandled = useCallback(
    () => latestRef.current.props.onAutoFocusHandled?.(),
    [],
  );
  const onTitleChange = useCallback((title: string) => {
    const { onTitleChange, session } = latestRef.current.props;
    if (
      session.status === "running" &&
      connectionRef.current?.isDrawingOldOutput() !== true
    ) {
      onTitleChange?.(title);
    }
  }, []);

  const handleKeyDownCapture = (event: KeyboardEvent) => {
    const command = commandRunner.getShortcutCommand(event.nativeEvent, [
      "terminal.find",
    ]);
    if (command === null || !commandRunner.dispatch(command, event.target)) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const rendererProps: ExperimentalTerminalRendererProps = {
    session,
    isOpen: isPanelOpen,
    autoFocus,
    onAutoFocusHandled,
    findRequest,
    copyOnSelect,
    appearance,
    connect,
    dispatchAppCommandKey: dispatchKey,
    openUrl,
    openFile,
    addToChat: onSelectionAddToChat ?? null,
    onTitleChange,
    tapFeedback,
  };

  return (
    <div
      ref={viewRef}
      className="h-full min-h-0"
      onKeyDownCapture={handleKeyDownCapture}
    >
      {replacement.kind === "loading" ? null : replacement.kind === "plugin" ? (
        <TerminalRenderer
          key={terminalKey(replacement.registration)}
          slot={replacement.registration}
          fallback={replacement.fallback}
          rendererProps={rendererProps}
        />
      ) : (
        <TerminalMissing />
      )}
    </div>
  );
}
