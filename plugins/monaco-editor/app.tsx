import { useCallback, useEffect, useRef, useState } from "react";
import {
  definePluginApp,
  experimental_useCodeTheme,
  useRpc,
  type PluginFileOpenerProps,
} from "@get-bb/plugin-sdk/app";
import type * as MonacoNs from "monaco-editor";
import { Icon } from "@/components/ui/icon";
import type { rpcContract } from "./server.js";
import {
  CLAIMED_EXTENSIONS,
  CLAIMED_FILENAMES,
  languageForPath,
} from "./lib/languages.js";
import {
  loadMonaco,
  overflowWidgetsNode,
  setOverflowWidgetsTheme,
} from "./lib/monaco-loader.js";
import { applyCodeTheme, editorBackground } from "./lib/monaco-theme.js";
import { cn } from "@/lib/utils";
import { FileToolbar, type SaveIndicator } from "./components/FileToolbar.js";
import { FileTreePanel } from "./components/FileTreePanel.js";
import {
  absoluteTreePath,
  treeRelativePath,
  type FlatEntry,
} from "./lib/file-tree.js";
import {
  EDITOR_COMMANDS,
  forgetEditor,
  isCommandAvailable,
  markEditorActive,
  runEditorCommand,
} from "./lib/editor-commands.js";

type DiscardAction = { kind: "reload" } | { kind: "open"; path: string };
type FileOperation =
  | { kind: "reload" }
  | { kind: "save"; expectedSha256: string | null };

type SaveState =
  | { kind: "clean" }
  | {
      kind: "reloaded";
      discardedContent: string;
      discardedSha256: string | null;
    }
  | { kind: "dirty" }
  | { kind: "saving" }
  | { kind: "error"; message: string }
  | { kind: "conflict"; currentSha256: string | null };

function needsDiscardConfirmation(state: SaveState): boolean {
  return state.kind !== "clean" && state.kind !== "reloaded";
}

function revealLineRange(
  editor: MonacoNs.editor.IStandaloneCodeEditor,
  lineRange: PluginFileOpenerProps["experimental_lineRange"],
) {
  const model = editor.getModel();
  if (lineRange == null || model === null) return;
  const startLineNumber = Math.min(
    lineRange.startLineNumber,
    model.getLineCount(),
  );
  const endLineNumber = Math.min(lineRange.endLineNumber, model.getLineCount());
  const selection = {
    startLineNumber,
    startColumn: 1,
    endLineNumber,
    endColumn: model.getLineMaxColumn(endLineNumber),
  };
  editor.setSelection(selection);
  editor.revealRangeInCenter(selection);
}

function MonacoFileOpener({
  path,
  source,
  Original,
  experimental_lineRange,
}: PluginFileOpenerProps) {
  const rpc = useRpc<typeof rpcContract>();
  const codeTheme = experimental_useCodeTheme();
  const codeThemeRef = useRef(codeTheme);
  codeThemeRef.current = codeTheme;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const conflictNoticeRef = useRef<HTMLDivElement | null>(null);
  const monacoRef = useRef<typeof MonacoNs | null>(null);
  const editorRef = useRef<MonacoNs.editor.IStandaloneCodeEditor | null>(null);

  const navigationRef = useRef({ path, lineRange: experimental_lineRange });

  const [activePath, setActivePath] = useState(path);
  useEffect(() => setActivePath(path), [path]);

  const sha256Ref = useRef<string | null>(null);
  const saveStateRef = useRef<SaveState>({ kind: "clean" });

  const [saveState, setSaveStateValue] = useState<SaveState>({ kind: "clean" });
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [pendingDiscard, setPendingDiscard] = useState<DiscardAction | null>(
    null,
  );
  const [isFilesOpen, setIsFilesOpen] = useState(false);
  const operationRef = useRef<FileOperation | null>(null);
  const [tree, setTree] = useState<{
    entries: readonly FlatEntry[];
    root: string;
    truncated: boolean;
    isLoading: boolean;
    error: string | null;
  }>({
    entries: [],
    root: "",
    truncated: false,
    isLoading: false,
    error: null,
  });
  const [status, setStatus] = useState<
    | { kind: "loading" }
    | { kind: "ready" }
    | { kind: "delegate"; reason: string }
    | { kind: "error"; message: string }
  >({ kind: "loading" });

  const setSaveState = useCallback((next: SaveState) => {
    saveStateRef.current = next;
    setSaveStateValue(next);
  }, []);

  const runFileOperation = useCallback(
    async (op: FileOperation) => {
      const editor = editorRef.current;
      if (!editor || operationRef.current !== null) return;
      const content = editor.getValue();
      operationRef.current = op;
      setPendingDiscard(null);
      if (op.kind === "save") setSaveState({ kind: "saving" });
      else setIsRefreshing(true);
      try {
        const target = { path: activePath, source };
        const result =
          op.kind === "save"
            ? await rpc.call("write", {
                ...target,
                content,
                expectedSha256: op.expectedSha256,
              })
            : await rpc.call("read", target);
        if (operationRef.current !== op) return;
        const edited = editor.getValue() !== content;
        if ("outcome" in result) {
          if (result.outcome === "conflict") {
            setSaveState({
              kind: "conflict",
              currentSha256: result.currentSha256,
            });
          } else {
            sha256Ref.current = result.sha256;
            setSaveState({ kind: edited ? "dirty" : "clean" });
          }
        } else if (result.kind === "text" && !edited) {
          const conflict = saveStateRef.current.kind === "conflict";
          const discardedSha256 = sha256Ref.current;
          sha256Ref.current = result.sha256;
          editor.setValue(result.content);
          setSaveState(
            conflict
              ? { kind: "reloaded", discardedContent: content, discardedSha256 }
              : { kind: "clean" },
          );
        }
      } catch (error) {
        if (operationRef.current !== op) return;
        setSaveState({
          kind: "error",
          message:
            error instanceof Error
              ? error.message
              : op.kind === "save"
                ? "Save failed"
                : "Reload failed",
        });
      } finally {
        if (operationRef.current === op) {
          operationRef.current = null;
          if (op.kind === "reload") setIsRefreshing(false);
        }
      }
    },
    [activePath, rpc, setSaveState, source],
  );

  const save = useCallback(() => {
    if (saveStateRef.current.kind === "conflict") {
      conflictNoticeRef.current?.focus();
      return;
    }
    void runFileOperation({ kind: "save", expectedSha256: sha256Ref.current });
  }, [runFileOperation]);

  const saveRef = useRef(save);
  saveRef.current = save;

  const undoReload = useCallback(() => {
    const current = saveStateRef.current;
    const editor = editorRef.current;
    if (current.kind !== "reloaded" || !editor) return;
    const currentSha256 = sha256Ref.current;
    sha256Ref.current = current.discardedSha256;
    editor.setValue(current.discardedContent);
    setSaveState({ kind: "conflict", currentSha256 });
    editor.focus();
  }, [setSaveState]);

  useEffect(() => {
    if (saveState.kind === "reloaded") conflictNoticeRef.current?.focus();
  }, [saveState.kind]);

  const treeKey = source.kind === "host" ? path : "";
  const treeRequestedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isFilesOpen || treeRequestedRef.current === treeKey) return;
    treeRequestedRef.current = treeKey;
    let cancelled = false;
    let settled = false;
    setTree((current) => ({ ...current, isLoading: true, error: null }));
    void rpc
      .call("tree", { path, source })
      .then((result) => {
        if (cancelled) return;
        settled = true;
        setTree({
          entries: result.entries,
          root: result.root,
          truncated: result.truncated,
          isLoading: false,
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        settled = true;
        treeRequestedRef.current = null;
        setTree({
          entries: [],
          root: "",
          truncated: false,
          isLoading: false,
          error:
            error instanceof Error ? error.message : "Could not list files",
        });
      });
    return () => {
      cancelled = true;
      if (!settled) treeRequestedRef.current = null;
    };
  }, [isFilesOpen, path, rpc, source, treeKey]);

  const navigate = (action: DiscardAction, confirmed = false) => {
    if (action.kind === "open" && action.path === activePath) return;
    if (action.kind === "reload" && operationRef.current !== null) return;
    if (!confirmed && needsDiscardConfirmation(saveStateRef.current)) {
      setPendingDiscard(action);
      return;
    }
    setPendingDiscard(null);
    if (action.kind === "open") setActivePath(action.path);
    else void runFileOperation(action);
  };

  const overwrite = () => {
    const current = saveStateRef.current;
    if (current.kind === "conflict") {
      void runFileOperation({
        kind: "save",
        expectedSha256: current.currentSha256,
      });
    }
  };

  useEffect(() => {
    let disposed = false;
    setStatus({ kind: "loading" });
    setIsRefreshing(false);
    setSaveState({ kind: "clean" });
    setPendingDiscard(null);

    void (async () => {
      try {
        const [{ baseUrl }, file] = await Promise.all([
          rpc.call("assets"),
          rpc.call("read", { path: activePath, source }),
        ]);
        if (disposed) return;
        if (file.kind === "unsupported") {
          setStatus({ kind: "delegate", reason: file.reason });
          return;
        }

        const monaco = await loadMonaco(baseUrl);
        if (disposed) return;
        const container = containerRef.current;
        if (!container) return;
        monacoRef.current = monaco;

        sha256Ref.current = file.sha256;
        const applied = applyCodeTheme(monaco, codeThemeRef.current);
        setOverflowWidgetsTheme(applied.base);
        const editor = monaco.editor.create(container, {
          value: file.content,
          language: languageForPath(activePath),
          automaticLayout: true,
          lineNumbers: "on",
          theme: applied.name,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          fontSize: 12,
          lineHeight: 20,
          fontFamily:
            getComputedStyle(document.documentElement).getPropertyValue(
              "--font-mono",
            ) || undefined,
          fixedOverflowWidgets: true,
          overflowWidgetsDomNode: overflowWidgetsNode(),
        });
        editorRef.current = editor;
        if (activePath === navigationRef.current.path) {
          revealLineRange(editor, navigationRef.current.lineRange);
        }
        const active = {
          editor,
          absolutePath: file.absolutePath,
          relativePath: file.relativePath,
        };
        markEditorActive(active);
        editor.onDidFocusEditorWidget(() => markEditorActive(active));
        setStatus({ kind: "ready" });

        editor.onDidChangeModelContent(() => {
          if (
            saveStateRef.current.kind === "clean" ||
            saveStateRef.current.kind === "reloaded"
          ) {
            setSaveState({ kind: "dirty" });
          }
        });
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () =>
          saveRef.current(),
        );
      } catch (error) {
        if (disposed) return;
        setStatus({
          kind: "error",
          message:
            error instanceof Error ? error.message : "Could not open this file",
        });
      }
    })();

    return () => {
      disposed = true;
      operationRef.current = null;
      if (editorRef.current) forgetEditor(editorRef.current);
      editorRef.current?.getModel()?.dispose();
      editorRef.current?.dispose();
      editorRef.current = null;
    };
  }, [activePath, rpc, setSaveState, source]);

  useEffect(() => {
    navigationRef.current = { path, lineRange: experimental_lineRange };
    const editor = editorRef.current;
    if (editor !== null && activePath === path) {
      revealLineRange(editor, experimental_lineRange);
    }
  }, [activePath, path, experimental_lineRange]);

  useEffect(() => {
    const monaco = monacoRef.current;
    if (monaco === null) return;
    const applied = applyCodeTheme(monaco, codeTheme);
    editorRef.current?.updateOptions({ theme: applied.name });
    setOverflowWidgetsTheme(applied.base);
  }, [codeTheme, status]);

  if (status.kind === "delegate") return <Original />;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {isFilesOpen ? (
        <FileTreePanel
          activePath={
            source.kind === "host"
              ? (treeRelativePath(tree.root, activePath) ?? "")
              : activePath
          }
          background={editorBackground(codeTheme.theme)}
          entries={tree.entries}
          error={tree.error}
          isLoading={tree.isLoading}
          root={tree.root}
          onClose={() => setIsFilesOpen(false)}
          onOpenFile={(entry) =>
            navigate({
              kind: "open",
              path:
                source.kind === "host"
                  ? absoluteTreePath(tree.root, entry)
                  : entry,
            })
          }
          truncated={tree.truncated}
        />
      ) : null}
      <FileToolbar
        path={activePath}
        indicator={indicatorFor(saveState, status)}
        saveConflict={saveState.kind === "conflict"}
        saveDisabled={
          status.kind !== "ready" || isRefreshing || saveState.kind === "saving"
        }
        onSave={save}
        isRefreshing={isRefreshing}
        onRefresh={() => navigate({ kind: "reload" })}
        isFilesOpen={isFilesOpen}
        onToggleFiles={() => setIsFilesOpen((open) => !open)}
      />
      <Notice
        conflictNoticeRef={conflictNoticeRef}
        isRefreshing={isRefreshing}
        onDiscardCancel={() => setPendingDiscard(null)}
        onDiscardConfirm={() => {
          if (pendingDiscard) navigate(pendingDiscard, true);
        }}
        onOverwrite={overwrite}
        onReload={() => navigate({ kind: "reload" }, true)}
        onUndoReload={undoReload}
        pendingDiscard={pendingDiscard}
        saveState={saveState}
        status={status}
      />
      <div ref={containerRef} className="min-h-0 flex-1" />
    </div>
  );
}

function indicatorFor(
  saveState: SaveState,
  status: { kind: string },
): SaveIndicator {
  if (status.kind === "error") return "error";
  switch (saveState.kind) {
    case "saving":
      return "saving";
    case "dirty":
      return "dirty";
    case "error":
    case "conflict":
      return "error";
    default:
      return "clean";
  }
}

function Notice({
  conflictNoticeRef,
  isRefreshing,
  onDiscardCancel,
  onDiscardConfirm,
  onOverwrite,
  onReload,
  onUndoReload,
  pendingDiscard,
  saveState,
  status,
}: {
  conflictNoticeRef: React.RefObject<HTMLDivElement | null>;
  isRefreshing: boolean;
  onDiscardCancel: () => void;
  onDiscardConfirm: () => void;
  onOverwrite: () => void;
  onReload: () => void;
  onUndoReload: () => void;
  pendingDiscard: DiscardAction | null;
  saveState: SaveState;
  status: { kind: string; message?: string };
}) {
  if (status.kind === "error") {
    return <NoticeRow tone="error">{status.message}</NoticeRow>;
  }
  if (saveState.kind === "conflict" && pendingDiscard === null) {
    return (
      <NoticeRow
        tone="warning"
        compact
        focusRef={conflictNoticeRef}
        label="File changed on disk, edits not saved."
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-2">
          <div className="flex min-w-0 max-w-full items-start gap-2">
            <Icon
              name="AlertTriangle"
              className="mt-1 size-4 shrink-0 text-warning-text"
              aria-hidden
            />
            <span className="min-w-0 text-left leading-6">
              File changed on disk, edits not saved.
            </span>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-6">
            <NoticeAction
              disabled={isRefreshing}
              onClick={onReload}
              title="Discard your edits and load the latest saved file"
            >
              Keep disk version
            </NoticeAction>
            <NoticeAction
              disabled={isRefreshing}
              onClick={onOverwrite}
              title="Replace the saved file with your edits"
            >
              Save my edits
            </NoticeAction>
          </div>
        </div>
      </NoticeRow>
    );
  }
  if (pendingDiscard) {
    const open = pendingDiscard.kind === "open";
    return (
      <NoticeRow tone="neutral">
        {open
          ? "Open " + pendingDiscard.path.split("/").at(-1)
          : "Reload from disk"}{" "}
        and discard your unsaved changes?
        <NoticeAction onClick={onDiscardConfirm}>
          {open ? "Discard and open" : "Discard"}
        </NoticeAction>
        <NoticeAction onClick={onDiscardCancel}>Cancel</NoticeAction>
      </NoticeRow>
    );
  }
  if (saveState.kind === "error") {
    return <NoticeRow tone="error">{saveState.message}</NoticeRow>;
  }
  if (saveState.kind === "reloaded") {
    return (
      <NoticeRow
        tone="neutral"
        compact
        focusRef={conflictNoticeRef}
        label="Disk version loaded."
      >
        <div className="flex min-w-0 flex-1 items-center justify-between gap-6 @min-[32rem]/file-conflict:justify-start">
          <span>Disk version loaded.</span>
          <NoticeAction disabled={isRefreshing} onClick={onUndoReload}>
            Undo
          </NoticeAction>
        </div>
      </NoticeRow>
    );
  }
  return null;
}

function NoticeRow({
  children,
  tone,
  compact = false,
  focusRef,
  label,
}: {
  children: React.ReactNode;
  tone: "error" | "warning" | "neutral";
  compact?: boolean;
  focusRef?: React.Ref<HTMLDivElement>;
  label?: string;
}) {
  return (
    <div
      ref={focusRef}
      role="status"
      aria-label={label}
      tabIndex={focusRef ? 0 : undefined}
      className={cn(
        "flex shrink-0 items-center gap-2 px-4 text-xs",
        compact
          ? "@container/file-conflict py-0.5 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none [&_button]:min-h-6 [&_button]:shrink-0 [&_button]:whitespace-nowrap"
          : "py-1.5",
        tone === "error"
          ? "bg-destructive/10 text-destructive"
          : tone === "warning"
            ? "bg-warning/10 text-foreground"
            : "bg-surface-recessed text-foreground",
      )}
    >
      {children}
    </div>
  );
}

function NoticeAction({
  children,
  disabled,
  onClick,
  title,
}: {
  children: React.ReactNode;
  disabled?: boolean;
  onClick: () => void;
  title?: string;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      title={title}
      className="cursor-pointer rounded-sm font-medium underline underline-offset-2 hover:opacity-80 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
    >
      {children}
    </button>
  );
}

export default definePluginApp((app) => {
  app.slots.fileOpener({
    id: "monaco",
    title: "File Editor",
    extensions: CLAIMED_EXTENSIONS,
    experimental_filenames: CLAIMED_FILENAMES,
    component: MonacoFileOpener,
  });

  for (const command of EDITOR_COMMANDS) {
    app.commands.register({
      id: command.id,
      title: command.title,
      isAvailable: () => isCommandAvailable(command),
      run: () => runEditorCommand(command),
    });
  }
});
