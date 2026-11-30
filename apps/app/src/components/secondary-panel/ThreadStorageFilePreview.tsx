import {
  FilePreview as FilePreviewSurface,
  type FilePreviewFile,
  type FilePreviewState,
  type TextFilePreviewKind,
} from "./FilePreview";
import { useEffect, useMemo, useState } from "react";
import { BbSourceCodeSplit } from "@/components/code/BbSourceCodeSplit";
import { hashSourceContents } from "@/components/code/source-code-budget";
import { useRequestPierreWorkerPool } from "@/lib/pierre-worker-pool-gate";
import type { MarkdownLinkRouting } from "@/components/ui/markdown-link-routing.js";
import { asHttpError, getHttpErrorMessage } from "@/lib/http-error";
import { extractErrorMessage } from "@bb/core-ui";
import type {
  FilePreview,
  FilePreviewLineRange,
  TextFilePreview,
} from "@bb/client-core";
import {
  FILE_PREVIEW_HTML_MAX_BYTES,
  isCsvFilePreview,
  isHtmlFilePreviewPath,
  isMarkdownFilePreview,
} from "@bb/client-core";

const GENERIC_HTML_IFRAME_SANDBOX = "allow-scripts";

interface SecondaryPanelFilePreviewProps {
  activePath: string;
  copyPath?: string | null;
  error?: Error | null;
  filePreview: FilePreview | undefined;
  htmlPreviewUrl?: string | null;
  isLoading: boolean;
  isRefreshing?: boolean;
  lineRange?: FilePreviewLineRange | null;
  markdownLinkRouting?: MarkdownLinkRouting;
  onSelectionAddToChat?: (text: string) => void;
  onOpenInEditor?: (path: string) => void;
  onRefresh?: () => void;
  statusLabel?: string | null;
}

interface BuildTextPreviewFileArgs {
  activePath: string;
  filePreview: TextFilePreview;
}

function buildTextPreviewCacheKey({
  activePath,
  filePreview,
}: BuildTextPreviewFileArgs): string {
  return [
    "file-preview",
    filePreview.url,
    filePreview.path,
    filePreview.name ?? activePath,
    filePreview.mimeType,
    hashSourceContents(filePreview.content),
  ].join(":");
}

function buildTextPreviewFile({
  activePath,
  filePreview,
}: BuildTextPreviewFileArgs): FilePreviewFile {
  return {
    cacheKey: buildTextPreviewCacheKey({ activePath, filePreview }),
    name: filePreview.name ?? activePath,
    contents: filePreview.content,
  };
}

function getTextPreviewKind(
  filePreview: TextFilePreview,
): TextFilePreviewKind | null {
  if (isCsvFilePreview(filePreview)) {
    return "csv";
  }
  if (isMarkdownFilePreview(filePreview)) {
    return "markdown";
  }
  return null;
}

function resolveFilePreviewErrorMessage(error: Error): string | null {
  const httpError = asHttpError(error);
  return httpError === null
    ? extractErrorMessage(error.message)
    : getHttpErrorMessage(httpError);
}

interface ResolveSecondaryPanelFilePreviewStateArgs {
  activePath: string;
  error: Error | null | undefined;
  filePreview: FilePreview | undefined;
  htmlPreviewUrl: string | null;
  isLoading: boolean;
  lineRange: FilePreviewLineRange | null;
}

function resolveSecondaryPanelFilePreviewState({
  activePath,
  error,
  filePreview,
  htmlPreviewUrl,
  isLoading,
  lineRange,
}: ResolveSecondaryPanelFilePreviewStateArgs): FilePreviewState {
  const hasCurrentPreview = filePreview?.path === activePath;
  if (asHttpError(error)?.status === 404) {
    return { kind: "not-found" };
  }
  if (error && !hasCurrentPreview) {
    const message = resolveFilePreviewErrorMessage(error);
    return message === null ? { kind: "error" } : { kind: "error", message };
  }

  if (isLoading || !filePreview || !hasCurrentPreview) {
    return { kind: "loading" };
  }

  if (
    htmlPreviewUrl !== null &&
    isHtmlFilePreviewPath(activePath) &&
    filePreview.kind === "text" &&
    new TextEncoder().encode(filePreview.content).byteLength <=
      FILE_PREVIEW_HTML_MAX_BYTES
  ) {
    return {
      kind: "html",
      file: buildTextPreviewFile({ activePath, filePreview }),
      iframe: {
        sandbox: GENERIC_HTML_IFRAME_SANDBOX,
        title: activePath,
        url: htmlPreviewUrl,
      },
      lineRange,
    };
  }

  if (filePreview.kind === "text") {
    if (filePreview.content.length === 0) {
      return { kind: "empty" };
    }
    return {
      kind: "ready",
      lineRange,
      textPreviewKind: getTextPreviewKind(filePreview),
      file: buildTextPreviewFile({ activePath, filePreview }),
    };
  }

  if (filePreview.kind === "image") {
    return { kind: "image", url: filePreview.url };
  }

  if (filePreview.kind === "video") {
    return { kind: "video", url: filePreview.url };
  }

  return {
    kind: "unsupported",
    file: {
      mimeType: filePreview.mimeType,
      name: filePreview.name ?? activePath.split("/").at(-1) ?? activePath,
      reason: filePreview.reason,
      sizeBytes: filePreview.sizeBytes,
      url: filePreview.url,
    },
  };
}

export function SecondaryPanelFilePreview({
  activePath,
  copyPath = null,
  error,
  filePreview,
  htmlPreviewUrl = null,
  isLoading,
  isRefreshing = false,
  lineRange = null,
  markdownLinkRouting,
  onSelectionAddToChat,
  onOpenInEditor,
  onRefresh,
  statusLabel = null,
}: SecondaryPanelFilePreviewProps) {
  const requestCodeWorkers = useRequestPierreWorkerPool();
  useEffect(() => {
    void BbSourceCodeSplit.preload();
    requestCodeWorkers();
  }, [requestCodeWorkers]);
  const state = resolveSecondaryPanelFilePreviewState({
    activePath,
    error,
    filePreview,
    htmlPreviewUrl,
    isLoading,
    lineRange,
  });
  const [refreshCount, setRefreshCount] = useState(0);
  const refresh = useMemo(
    () =>
      onRefresh === undefined
        ? undefined
        : () => {
            setRefreshCount((count) => count + 1);
            onRefresh();
          },
    [onRefresh],
  );
  const versionedMarkdownLinkRouting = useMemo(() => {
    const localImage = markdownLinkRouting?.localImage;
    if (localImage === undefined || refreshCount === 0) {
      return markdownLinkRouting;
    }
    return {
      ...markdownLinkRouting,
      localImage: {
        ...localImage,
        resolveSrc: (...args: Parameters<typeof localImage.resolveSrc>) => {
          const src = localImage.resolveSrc(...args);
          return `${src}${src.includes("?") ? "&" : "?"}v=${refreshCount}`;
        },
      },
    };
  }, [markdownLinkRouting, refreshCount]);
  return (
    <FilePreviewSurface
      path={activePath}
      download={
        filePreview &&
        state.kind !== "loading" &&
        state.kind !== "not-found" &&
        state.kind !== "error"
          ? {
              url: filePreview.url,
              fileName:
                (filePreview.name ?? activePath).split(/[\\/]/).at(-1) ??
                activePath,
            }
          : null
      }
      copyPath={copyPath}
      onSelectionAddToChat={onSelectionAddToChat}
      onOpenInEditor={onOpenInEditor}
      onRefresh={refresh}
      isRefreshing={isRefreshing}
      markdownLinkRouting={
        state.kind === "ready" ? versionedMarkdownLinkRouting : undefined
      }
      statusLabel={statusLabel}
      state={state}
    />
  );
}
