import { Spinner } from "@astryxdesign/core/Spinner";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import {
  type ResolvedKeybindingsConfig,
  type ScopedThreadRef,
} from "@bb-box/agents-shared/types";
import { filePreviewDelimiter } from "@bb-box/agents-shared/delimitedPreview";
import {
  isWorkspaceAudioPreviewPath,
  isWorkspaceImagePreviewPath,
  isWorkspaceVideoPreviewPath,
} from "@bb-box/agents-shared/filePreview";
import {
  VirtualizedFile,
  type File as FileInstance,
  type PostRenderPhase,
} from "@pierre/diffs";
import { useWarmDiffWorkerPool } from "../DiffWorkerPoolProvider"; // agents
import { useFilesystemReadAccess } from "~/state/filesystem";
import { mediaFileReference } from "~/model/mediaReference";
import { FolderTree, WrapTextIcon } from "~/lib/icons";
import { Code2, Eye, Table2 } from "~/lib/iconNodes";
import * as Schema from "effect/Schema";
import { useEffect, useRef, useState } from "react";

import { isBrowserPreviewFile } from "~/browser/openFileInPreview";
import { useAssetUrlRefresh, useAssetUrlState } from "~/assets/assetUrls";
import { MediaVideoPlayer } from "~/components/media/MediaVideoPlayer";
import {
  MediaActions,
  type MediaActionSource,
} from "~/components/media/MediaActions";
import { MorphIcon } from "~/components/MorphIcon";
import { useClientSettings, updateClientSettings } from "~/hooks/useSettings";
import { useTheme } from "~/hooks/useTheme";
import {
  getLocalStorageItem,
  setLocalStorageItem,
  useLocalStorage,
} from "~/hooks/useLocalStorage";
import { useWorkspaceMutationRefresh } from "~/hooks/useWorkspaceMutationRefresh";
import { cn } from "~/lib/utils";
import type { ChatFileAttachment } from "~/types";
import { isHostPath } from "@bb-box/agents-shared/path";
import { resolvePathLinkTarget } from "@bb-box/agents-shared/fileLinks";
import { type DraftId } from "~/composerDraftStore";

import { AttachmentFilePreview } from "./AttachmentFilePreview";
import { AudioPreview } from "./AudioPreview";
import { BrowserDocumentFrame, isPdfPreviewFile } from "./BrowserDocumentFrame";
import { DelimitedTablePreview } from "./DelimitedTablePreview";
import FileBrowserPanel from "./FileBrowserPanel";
import { FileBreadcrumbs } from "./FileBreadcrumbs";
import {
  breadcrumbPathOf,
  retainedBreadcrumbTrail,
  trailChildOf,
} from "./filePath";
import { FileMarkdownPreview } from "./FileMarkdownPreview";
import {
  FILE_LINK_REVEAL_ATTRIBUTE,
  FILE_SURFACE_SUBHEADER_CLASS,
  FileSurfaceAction,
  FileSurfaceFailure,
  FileSurfaceLoading,
} from "./fileSurfaceChrome";
import SourceFilePreview from "./ReadOnlySourcePreview";
import { resolveCenteredFileLineScrollTop } from "./fileLineReveal";
import { projectFileCacheKey } from "./fileContentRevision";
import {
  filePreviewReadErrorMessage,
  isMarkdownPreviewFile,
  resolveFilePreviewPath,
  shouldShowFileExplorer,
  workspaceAssetResource,
} from "./filePreviewMode";
import { useProjectFileQuery } from "./projectFilesQueryState";

interface FilePreviewPanelProps {
  cwd: string;
  projectName: string;
  relativePath: string | null;
  attachment?: ChatFileAttachment;
  threadRef: ScopedThreadRef;
  composerDraftTarget: ScopedThreadRef | DraftId;
  keybindings: ResolvedKeybindingsConfig;
  revealLine: number | null;
  revealRequestId: number;
  onOpenFile: (relativePath: string) => void;
  /** Moves this folder browser to another folder in place; see `navigateFolder`. */
  onNavigateFolder: (
    relativePath: string,
    folderTrail: string,
    keepSource: boolean,
  ) => void;
  /** The deeper path breadcrumbs keep after the browser moved up; see `navigateFolder`. */
  folderTrail: string | undefined;
  onPendingChange: (relativePath: string, pending: boolean) => void;
  selectedFilePending: boolean;
  workspaceMutationId: string | null;
}

const FILE_EXPLORER_STORAGE_KEY = "agents:file-explorer-open";
const RENDER_MARKDOWN_STORAGE_KEY = "agents:render-markdown";
const RENDER_BROWSER_FILE_STORAGE_KEY = "agents:render-browser-file";
const RENDER_TABLE_STORAGE_KEY = "agents:render-table";
type FilePostRender = <LAnnotation>(
  fileContainer: HTMLElement,
  instance: FileInstance<LAnnotation, undefined>,
  phase: PostRenderPhase,
) => void;

function WorkspaceImagePreview(props: {
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly absolutePath: string;
  readonly workspaceRoot: string;
  readonly alt: string;
  readonly workspaceMutationId: string | null;
}) {
  const resource = workspaceAssetResource({
    kind: "workspace-file",
    threadRef: props.threadRef,
    draft: props.draft,
    workspaceRoot: props.workspaceRoot,
    absolutePath: props.absolutePath,
  });
  const assetUrl = useAssetUrlState(resource);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const revisionSuffix =
    props.workspaceMutationId === null
      ? ""
      : `${assetUrl._tag === "Success" && assetUrl.url.includes("?") ? "&" : "?"}workspace-revision=${encodeURIComponent(props.workspaceMutationId)}`;
  const imageUrl =
    assetUrl._tag === "Success" ? `${assetUrl.url}${revisionSuffix}` : null;
  const actionsSource: MediaActionSource = {
    kind: "image",
    name: props.alt,
    src: imageUrl,
    reference: mediaFileReference(props.absolutePath, props.workspaceRoot),
    asset: { resource },
  };

  if (
    assetUrl._tag === "Failure" ||
    (imageUrl !== null && failedUrl === imageUrl)
  ) {
    return (
      <MediaActions source={actionsSource}>
        <div className="flex min-h-0 flex-1 items-center justify-center px-6 text-center text-xs leading-relaxed text-destructive">
          Unable to load workspace image.
        </div>
      </MediaActions>
    );
  }

  return assetUrl._tag === "Success" && imageUrl !== null ? (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
      <MediaActions source={actionsSource}>
        <img
          className="max-h-full max-w-full object-contain"
          src={imageUrl}
          alt={props.alt}
          onError={() => setFailedUrl(imageUrl)}
        />
      </MediaActions>
    </div>
  ) : (
    <div className="flex min-h-0 flex-1 items-center justify-center">
      <Spinner size="lg" />
    </div>
  );
}

/**
 * HTML runs in a sandboxed frame with an opaque origin, so a page cannot reach
 * the app's session or storage.
 */
function WorkspaceBrowserPreview(props: {
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly absolutePath: string;
  readonly workspaceRoot: string;
  readonly title: string;
  readonly workspaceMutationId: string | null;
}) {
  const insideWorkspace =
    mediaFileReference(props.absolutePath, props.workspaceRoot).relativePath !==
    undefined;
  const resource = workspaceAssetResource({
    kind: insideWorkspace ? "workspace-file" : "media-file",
    threadRef: props.threadRef,
    draft: props.draft,
    workspaceRoot: props.workspaceRoot,
    absolutePath: props.absolutePath,
  });
  const assetUrl = useAssetUrlState(resource);
  const revisionSuffix =
    props.workspaceMutationId === null
      ? ""
      : `${assetUrl._tag === "Success" && assetUrl.url.includes("?") ? "&" : "?"}workspace-revision=${encodeURIComponent(props.workspaceMutationId)}`;

  if (assetUrl._tag === "Failure") {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-6 text-center text-xs leading-relaxed text-destructive">
        Unable to load file preview.
      </div>
    );
  }
  if (assetUrl._tag !== "Success") {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Spinner size="lg" />
      </div>
    );
  }
  return (
    <BrowserDocumentFrame
      src={`${assetUrl.url}${revisionSuffix}`}
      documentKey={`${resource._tag}:${props.threadRef.threadId}:${props.absolutePath}:${props.workspaceMutationId}`}
      title={props.title}
      pdf={isPdfPreviewFile(props.absolutePath)}
    />
  );
}

function WorkspaceVideoPreview(props: {
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly absolutePath: string;
  readonly workspaceRoot: string;
  readonly name: string;
  readonly workspaceMutationId: string | null;
}) {
  const resource = workspaceAssetResource({
    kind: "media-file",
    threadRef: props.threadRef,
    draft: props.draft,
    workspaceRoot: props.workspaceRoot,
    absolutePath: props.absolutePath,
  });
  const assetUrl = useAssetUrlState(resource);
  const refreshAssetUrl = useAssetUrlRefresh(resource);
  useWorkspaceMutationRefresh({
    mutationId: props.workspaceMutationId,
    resourceKey: JSON.stringify([resource]),
    refresh: () => {
      void refreshAssetUrl().catch(() => undefined);
    },
  });
  const revisionSuffix =
    props.workspaceMutationId === null
      ? ""
      : `${assetUrl._tag === "Success" && assetUrl.url.includes("?") ? "&" : "?"}workspace-revision=${encodeURIComponent(props.workspaceMutationId)}`;
  const latestUrl =
    assetUrl._tag === "Success" ? `${assetUrl.url}${revisionSuffix}` : null;

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-4">
      <MediaVideoPlayer
        src={latestUrl}
        sourceFailed={assetUrl._tag === "Failure"}
        label={props.name}
        revision={props.workspaceMutationId}
        preload="metadata"
        className="flex h-full min-h-0 w-full max-w-5xl items-center justify-center"
        onRetry={refreshAssetUrl}
        actionsSource={{
          kind: "video",
          name: props.name,
          src: latestUrl,
          reference: mediaFileReference(
            props.absolutePath,
            props.workspaceRoot,
          ),
          asset: { resource },
        }}
      />
    </div>
  );
}

function WorkspaceAudioPreview(props: {
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly absolutePath: string;
  readonly workspaceRoot: string;
  readonly name: string;
  readonly workspaceMutationId: string | null;
}) {
  const resource = workspaceAssetResource({
    kind: "media-file",
    threadRef: props.threadRef,
    draft: props.draft,
    workspaceRoot: props.workspaceRoot,
    absolutePath: props.absolutePath,
  });
  const assetUrl = useAssetUrlState(resource);
  const refreshAssetUrl = useAssetUrlRefresh(resource);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  useWorkspaceMutationRefresh({
    mutationId: props.workspaceMutationId,
    resourceKey: JSON.stringify([resource]),
    refresh: () => {
      void refreshAssetUrl().catch(() => undefined);
    },
  });
  const revisionSuffix =
    props.workspaceMutationId === null
      ? ""
      : `${assetUrl._tag === "Success" && assetUrl.url.includes("?") ? "&" : "?"}workspace-revision=${encodeURIComponent(props.workspaceMutationId)}`;
  const url =
    assetUrl._tag === "Success" ? `${assetUrl.url}${revisionSuffix}` : null;
  if (assetUrl._tag === "Failure" || (url !== null && failedUrl === url)) {
    return (
      <FileSurfaceFailure
        message="Unable to load audio."
        onRetry={() => {
          setFailedUrl(null);
          void refreshAssetUrl().catch(() => undefined);
        }}
      />
    );
  }
  if (url === null) return <FileSurfaceLoading />;
  return (
    <AudioPreview
      src={url}
      name={props.name}
      onError={() => setFailedUrl(url)}
    />
  );
}

function clampFileLine(contents: string, requestedLine: number): number {
  let lineCount = 1;
  for (let index = 0; index < contents.length; index += 1) {
    const character = contents.charCodeAt(index);
    if (character === 10) {
      lineCount += 1;
    } else if (character === 13) {
      lineCount += 1;
      if (contents.charCodeAt(index + 1) === 10) index += 1;
    }
  }
  return Math.min(Math.max(1, requestedLine), lineCount);
}

function updateFileLinkReveal(
  fileContainer: HTMLElement,
  line: number | null,
): void {
  const root = fileContainer.shadowRoot ?? fileContainer;
  for (const element of root.querySelectorAll<HTMLElement>(
    `[${FILE_LINK_REVEAL_ATTRIBUTE}]`,
  )) {
    element.removeAttribute(FILE_LINK_REVEAL_ATTRIBUTE);
  }
  if (line === null) return;

  root
    .querySelector<HTMLElement>(`[data-line="${line}"]`)
    ?.setAttribute(FILE_LINK_REVEAL_ATTRIBUTE, "");
  root
    .querySelector<HTMLElement>(`[data-column-number="${line}"]`)
    ?.setAttribute(FILE_LINK_REVEAL_ATTRIBUTE, "");
}

const REVEAL_MAX_ATTEMPTS = 30;
/**
 * After scrolling to the target, hold it for a short window so late
 * programmatic scroll resets (editable-editor focus and state restoration)
 * cannot silently snap the file back to the top.
 */
const REVEAL_GUARD_FRAMES = 20;
const REVEAL_GUARD_TOLERANCE_PX = 2;

interface FileRevealState {
  frameId: number | null;
  cancelGuard: (() => void) | null;
  handledRequestId: number | null;
  latestRequestId: number | null;
}

function useFileLineReveal(
  relativePath: string | null,
  revealLine: number | null,
  revealRequestId: number,
): FilePostRender {
  const [revealStatesByPath] = useState(
    () => new Map<string, FileRevealState>(),
  );

  return (fileContainer, instance, phase) => {
    if (relativePath === null) return;

    const existingState = revealStatesByPath.get(relativePath);
    const state: FileRevealState = existingState ?? {
      frameId: null,
      cancelGuard: null,
      handledRequestId: null,
      latestRequestId: null,
    };
    if (!existingState) revealStatesByPath.set(relativePath, state);

    const cancelPendingReveal = () => {
      if (state.frameId !== null) {
        cancelAnimationFrame(state.frameId);
        state.frameId = null;
      }
      state.cancelGuard?.();
    };

    if (phase === "unmount") {
      cancelPendingReveal();
      return;
    }

    const contents = instance.file?.contents;
    const targetLine =
      revealLine === null || contents === undefined
        ? null
        : clampFileLine(contents, revealLine);
    updateFileLinkReveal(fileContainer, targetLine);

    if (!(instance instanceof VirtualizedFile)) return;

    if (state.latestRequestId !== revealRequestId) {
      cancelPendingReveal();
      state.latestRequestId = revealRequestId;
      state.handledRequestId = null;
    }

    if (revealLine === null) {
      fileContainer.style.minHeight = "";
      return;
    }

    const scrollContainer = fileContainer.closest<HTMLElement>(
      ".file-preview-virtualizer",
    );
    if (!scrollContainer) return;
    fileContainer.style.minHeight = `${Math.ceil(
      Math.max(instance.height, scrollContainer.clientHeight),
    )}px`;

    if (state.handledRequestId === revealRequestId || state.frameId !== null) {
      return;
    }

    const resolveScrollTarget = (line: number): number | null => {
      const linePosition = instance.getLinePosition(line);
      if (!linePosition) return null;

      const scrollContainerRect = scrollContainer.getBoundingClientRect();
      const fileTop =
        scrollContainer.scrollTop +
        fileContainer.getBoundingClientRect().top -
        scrollContainerRect.top;
      const root = fileContainer.shadowRoot ?? fileContainer;
      const renderedLineElement = root.querySelector<HTMLElement>(
        `[data-line="${line}"]`,
      );
      const renderedLineRect = renderedLineElement?.getBoundingClientRect();

      return resolveCenteredFileLineScrollTop({
        scrollTop: scrollContainer.scrollTop,
        scrollHeight: scrollContainer.scrollHeight,
        viewportTop: scrollContainerRect.top,
        viewportHeight: scrollContainer.clientHeight,
        fileTop,
        estimatedLine: linePosition,
        ...(renderedLineRect && renderedLineRect.height > 0
          ? {
              renderedLine: {
                top: renderedLineRect.top,
                height: renderedLineRect.height,
              },
            }
          : {}),
      });
    };

    const guardScrollTarget = (line: number) => {
      let framesLeft = REVEAL_GUARD_FRAMES;
      let guardFrameId: number | null = null;
      const cancelGuard = () => {
        if (guardFrameId !== null) {
          cancelAnimationFrame(guardFrameId);
          guardFrameId = null;
        }
        scrollContainer.removeEventListener("wheel", cancelGuard);
        scrollContainer.removeEventListener("touchstart", cancelGuard);
        scrollContainer.removeEventListener("pointerdown", cancelGuard, true);
        window.removeEventListener("keydown", cancelGuard, true);
        if (state.cancelGuard === cancelGuard) state.cancelGuard = null;
      };
      scrollContainer.addEventListener("wheel", cancelGuard, { passive: true });
      scrollContainer.addEventListener("touchstart", cancelGuard, {
        passive: true,
      });
      // Pierre stops gutter pointer events from bubbling. Listen in capture
      // so starting a comment cancels the reveal guard before the row expands.
      scrollContainer.addEventListener("pointerdown", cancelGuard, {
        passive: true,
        capture: true,
      });
      window.addEventListener("keydown", cancelGuard, true);
      const holdTarget = () => {
        guardFrameId = null;
        framesLeft -= 1;
        if (framesLeft <= 0 || !scrollContainer.isConnected) {
          cancelGuard();
          return;
        }
        const targetTop = resolveScrollTarget(line);
        if (
          targetTop !== null &&
          Math.abs(scrollContainer.scrollTop - targetTop) >
            REVEAL_GUARD_TOLERANCE_PX
        ) {
          scrollContainer.scrollTop = targetTop;
        }
        guardFrameId = requestAnimationFrame(holdTarget);
      };
      guardFrameId = requestAnimationFrame(holdTarget);
      state.cancelGuard = cancelGuard;
    };

    const scheduleReveal = (attempt: number) => {
      state.frameId = requestAnimationFrame(() => {
        state.frameId = null;
        if (
          state.latestRequestId !== revealRequestId ||
          !fileContainer.isConnected
        ) {
          return;
        }

        // Contents and line metrics can lag the first post-render on fresh
        // mounts; clamping against missing contents would scroll to line 1
        // and wrongly mark the request handled.
        const currentContents = instance.file?.contents;
        const line =
          currentContents === undefined
            ? null
            : clampFileLine(currentContents, revealLine);
        const targetTop = line === null ? null : resolveScrollTarget(line);
        if (line === null || targetTop === null) {
          if (attempt < REVEAL_MAX_ATTEMPTS) scheduleReveal(attempt + 1);
          return;
        }
        updateFileLinkReveal(fileContainer, line);

        scrollContainer.scrollTop = targetTop;
        state.handledRequestId = revealRequestId;
        guardScrollTarget(line);
      });
    };

    scheduleReveal(0);
  };
}

function RenderedMarkdownSurface({
  cwd,
  relativePath,
  contents,
  threadRef,
  workspaceMutationId,
}: {
  cwd: string;
  relativePath: string;
  contents: string;
  threadRef: ScopedThreadRef;
  workspaceMutationId: string | null;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <FileMarkdownPreview
        text={contents}
        cwd={cwd}
        relativePath={relativePath}
        threadRef={threadRef}
        workspaceMutationId={workspaceMutationId}
      />
    </div>
  );
}

function renderedToggleLabel(
  mode: "markdown" | "html" | "table",
  rendered: boolean,
): string {
  if (mode === "markdown")
    return rendered ? "Show markdown source" : "Show rendered markdown";
  if (mode === "table") return rendered ? "Show source" : "Show table";
  return rendered ? "Show HTML source" : "Show rendered page";
}

function initialExplorerOpen(): boolean {
  try {
    return (
      getLocalStorageItem(FILE_EXPLORER_STORAGE_KEY, Schema.Boolean) ?? true
    );
  } catch (error) {
    console.error(error);
    return true;
  }
}

export default function FilePreviewPanel({
  cwd,
  projectName,
  relativePath: requestedPath,
  attachment,
  threadRef,
  composerDraftTarget,
  keybindings,
  revealLine,
  revealRequestId,
  onOpenFile,
  onNavigateFolder,
  folderTrail,
  onPendingChange,
  selectedFilePending,
  workspaceMutationId,
}: FilePreviewPanelProps) {
  const relativePath =
    attachment === undefined
      ? resolveFilePreviewPath(requestedPath, cwd)
      : requestedPath;
  const draft = typeof composerDraftTarget === "string";
  useTheme();
  const wordWrap = useClientSettings((settings) => settings.wordWrap);
  const isVideo =
    relativePath !== null && isWorkspaceVideoPreviewPath(relativePath);
  const isAudio =
    relativePath !== null &&
    !isVideo &&
    isWorkspaceAudioPreviewPath(relativePath);
  const isImage =
    relativePath !== null &&
    !isVideo &&
    isWorkspaceImagePreviewPath(relativePath);
  const isMedia = isImage || isVideo || isAudio;
  const isPdf = relativePath !== null && isPdfPreviewFile(relativePath);
  const isHtml =
    relativePath !== null && !isPdf && isBrowserPreviewFile(relativePath);
  const isHostFile =
    attachment !== undefined ||
    (relativePath !== null && isHostPath(relativePath));
  const fileAccess = useFilesystemReadAccess();
  const { canReadFiles } = fileAccess;
  // agents: the highlighter's code and its workers are started when Files opens, not when the first file is clicked.
  useWarmDiffWorkerPool(attachment === undefined);
  // Media and PDFs render from their absolute path, so their contents are never
  // shown. The read still runs: a folder named `assets.png` is only knowable as a
  // folder from the read failure, and the server stats before reading, so a folder
  // costs an open and a stat and returns no body.
  const file = useProjectFileQuery(
    cwd,
    relativePath,
    attachment === undefined && relativePath !== null,
  );
  // A chat link cannot tell a folder from a file, so a folder arrives here as
  // a file surface and the read fails. Keep the breadcrumbs, drop the preview
  // pane, and let the tree fill the surface with the folder revealed. Mutation
  // refresh stays on so the surface notices if the path becomes a file. A host
  // folder outside the workspace gets a tree of its own, rooted at that folder.
  // `folderTrail` is set only when crumbs walked the browser up: the deeper path
  // kept for the way back down. The explorer (`""`) shows crumbs only then.
  const breadcrumbPath =
    attachment !== undefined
      ? null
      : (relativePath ?? (folderTrail === undefined ? null : ""));
  // A host trail that walked up to the workspace root (`/repo/project` is `""`) no
  // longer passes through the current path, so the crumbs start over there.
  const breadcrumbTrail =
    breadcrumbPath === null
      ? null
      : retainedBreadcrumbTrail(folderTrail, breadcrumbPath);
  // The trail only continues below folders, so a surface with one is a folder
  // before its read settles, and walking up never flashes a file preview.
  const isFolder =
    attachment === undefined &&
    (file.isNotFile ||
      (folderTrail !== undefined && file.data === null && file.error === null));
  const hostFolderPath = isFolder && isHostFile ? relativePath : null;
  // Everything preview-related keys off previewPath; a folder has no preview.
  const previewPath = isFolder ? null : relativePath;
  const [explorerOpen, setExplorerOpen] = useState(initialExplorerOpen);
  const showExplorer = shouldShowFileExplorer({
    relativePath: previewPath,
    explorerOpen,
    attachmentOpen: attachment !== undefined,
  });
  const [renderMarkdownPreferred, setRenderMarkdownPreferred] = useLocalStorage(
    RENDER_MARKDOWN_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const [renderBrowserFilePreferred, setRenderBrowserFilePreferred] =
    useLocalStorage(RENDER_BROWSER_FILE_STORAGE_KEY, true, Schema.Boolean);
  const [renderTablePreferred, setRenderTablePreferred] = useLocalStorage(
    RENDER_TABLE_STORAGE_KEY,
    true,
    Schema.Boolean,
  );
  // Paired with the path on purpose: each file surface counts its reveals from
  // one, so a bare id would let a dismissed reveal on one file swallow the first
  // reveal on the next.
  const [handledReveal, setHandledReveal] = useState<{
    path: string;
    requestId: number;
  } | null>(null);
  const breadcrumbRef = useRef<HTMLDivElement>(null);
  const isMarkdown = previewPath ? isMarkdownPreviewFile(previewPath) : false;
  const tableDelimiter =
    previewPath && attachment === undefined
      ? filePreviewDelimiter({ name: previewPath })
      : null;
  const revealHandled =
    revealLine === null ||
    (handledReveal?.path === relativePath &&
      handledReveal.requestId === revealRequestId);
  const renderMarkdown = isMarkdown && renderMarkdownPreferred && revealHandled;
  const renderBrowserFile =
    isPdf || (isHtml && renderBrowserFilePreferred && revealHandled);
  const renderTable =
    tableDelimiter !== null && renderTablePreferred && revealHandled;
  const renderedMode = isMarkdown
    ? ("markdown" as const)
    : tableDelimiter
      ? ("table" as const)
      : isHtml
        ? ("html" as const)
        : null;
  const canToggleRendered =
    previewPath !== null && attachment === undefined && renderedMode !== null;
  const showsRawText =
    previewPath !== null &&
    file.data !== null &&
    !(isMarkdown && renderMarkdown) &&
    !(tableDelimiter && renderTable) &&
    !renderBrowserFile;
  const rendered = isMarkdown
    ? renderMarkdown
    : tableDelimiter
      ? renderTable
      : renderBrowserFile;
  const setRenderedPreferred = isMarkdown
    ? setRenderMarkdownPreferred
    : tableDelimiter
      ? setRenderTablePreferred
      : setRenderBrowserFilePreferred;
  // A file keeps its tab; walking up from it opens a folder browser beside it.
  // The trail's end keeps its own spelling (`C:/a` or `C:\a`), so it finds its tab.
  const navigateToFolder = (crumbPath: string) => {
    const path =
      breadcrumbTrail !== null &&
      breadcrumbPathOf(breadcrumbTrail) === crumbPath
        ? breadcrumbTrail
        : crumbPath;
    onNavigateFolder(
      path,
      retainedBreadcrumbTrail(breadcrumbTrail ?? undefined, path),
      !isFolder,
    );
  };
  const absolutePath =
    breadcrumbPath === ""
      ? cwd
      : relativePath && attachment === undefined
        ? resolvePathLinkTarget(relativePath, cwd)
        : null;
  const onFilePostRender = useFileLineReveal(
    relativePath,
    revealLine,
    revealRequestId,
  );
  useWorkspaceMutationRefresh({
    enabled:
      attachment === undefined &&
      relativePath !== null &&
      // Media and PDFs never show their contents, so re-reading them on every
      // workspace mutation is waste. A folder named like one still re-reads, so
      // it notices when the path becomes a file.
      (isFolder || (!isMedia && !isPdf)) &&
      !selectedFilePending,
    // agents: a file read for the first time is not read twice (the first read ended, the same one sent again).
    loadingAfresh: file.isPending && file.data === null,
    mutationId: workspaceMutationId,
    refresh: file.refresh,
    resourceKey: `file:${cwd}:${relativePath ?? ""}`,
  });

  useEffect(() => {
    const crumbs =
      breadcrumbRef.current?.querySelectorAll<HTMLElement>("[data-file-crumb]");
    // Show the deepest crumb when it fits, but never at the cost of the current one.
    crumbs?.[crumbs.length - 1]?.scrollIntoView({
      block: "nearest",
      inline: "end",
    });
    breadcrumbRef.current
      ?.querySelector<HTMLElement>("[data-current-file-crumb='true']")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new path or trail re-renders the crumbs, so the current one scrolls back into view.
  }, [breadcrumbPath, breadcrumbTrail]);

  const toggleExplorer = () => {
    setExplorerOpen((current) => {
      const next = !current;
      try {
        setLocalStorageItem(FILE_EXPLORER_STORAGE_KEY, next, Schema.Boolean);
      } catch (error) {
        console.error(error);
      }
      return next;
    });
  };

  if (attachment === undefined && !canReadFiles) {
    if (fileAccess.isPending) {
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <Spinner size="md" label="Checking file access..." />
        </div>
      );
    }
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        <EmptyState
          isCompact
          title={fileAccess.error ?? "This connection cannot read host files."}
        />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {breadcrumbPath !== null && breadcrumbTrail !== null ? (
        <div className={FILE_SURFACE_SUBHEADER_CLASS} data-surface-subheader>
          <div
            ref={breadcrumbRef}
            className="h-full min-w-0 flex-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            data-file-breadcrumbs
          >
            <div className="flex h-full w-max min-w-full items-center text-xs">
              <FileBreadcrumbs
                cwd={cwd}
                onNavigateFolder={navigateToFolder}
                onOpenFile={onOpenFile}
                projectName={projectName}
                relativePath={breadcrumbPath}
                trail={breadcrumbTrail}
                workspaceMutationId={workspaceMutationId}
              />
            </div>
          </div>
          {canToggleRendered && renderedMode ? (
            <FileSurfaceAction
              label={renderedToggleLabel(renderedMode, rendered)}
              pressed={rendered}
              onPress={() => {
                const pressed = !rendered;
                setRenderedPreferred(pressed);
                setHandledReveal(
                  pressed && relativePath !== null
                    ? { path: relativePath, requestId: revealRequestId }
                    : null,
                );
              }}
            >
              <MorphIcon
                className="size-3.5"
                icon={
                  rendered ? Code2 : renderedMode === "table" ? Table2 : Eye
                }
              />
            </FileSurfaceAction>
          ) : null}
          {showsRawText ? (
            <FileSurfaceAction
              label={wordWrap ? "Disable word wrap" : "Enable word wrap"}
              pressed={wordWrap}
              onPress={() => updateClientSettings({ wordWrap: !wordWrap })}
            >
              <WrapTextIcon className="size-3.5" />
            </FileSurfaceAction>
          ) : null}

          {!isHostFile && previewPath !== null ? (
            <FileSurfaceAction
              label={explorerOpen ? "Hide file explorer" : "Show file explorer"}
              pressed={explorerOpen}
              onPress={toggleExplorer}
            >
              <FolderTree className="size-3.5" />
            </FileSurfaceAction>
          ) : null}
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          className={cn(
            "min-w-0 flex-1 flex-col overflow-hidden",
            previewPath ? "flex" : "hidden",
          )}
        >
          {isFolder ? null : relativePath && attachment ? (
            <AttachmentFilePreview
              key={`${attachment.id}`}
              name={attachment.name}
              mimeType={attachment.mimeType}
              sizeBytes={attachment.sizeBytes}
              asset={{ attachmentId: attachment.id }}
              htmlRender={attachment.htmlRender === true}
              threadRef={threadRef}
            />
          ) : relativePath && isVideo && absolutePath ? (
            <WorkspaceVideoPreview
              key={`${threadRef.threadId}:${absolutePath}`}
              threadRef={threadRef}
              draft={draft}
              absolutePath={absolutePath}
              workspaceRoot={cwd}
              name={relativePath}
              workspaceMutationId={workspaceMutationId}
            />
          ) : relativePath && isAudio && absolutePath ? (
            <WorkspaceAudioPreview
              key={`${threadRef.threadId}:${absolutePath}`}
              threadRef={threadRef}
              draft={draft}
              absolutePath={absolutePath}
              workspaceRoot={cwd}
              name={relativePath}
              workspaceMutationId={workspaceMutationId}
            />
          ) : relativePath && isImage && absolutePath ? (
            <WorkspaceImagePreview
              key={absolutePath}
              threadRef={threadRef}
              draft={draft}
              absolutePath={absolutePath}
              workspaceRoot={cwd}
              alt={relativePath}
              workspaceMutationId={workspaceMutationId}
            />
          ) : relativePath && renderBrowserFile && absolutePath ? (
            <WorkspaceBrowserPreview
              key={absolutePath}
              threadRef={threadRef}
              draft={draft}
              absolutePath={absolutePath}
              workspaceRoot={cwd}
              title={relativePath}
              workspaceMutationId={workspaceMutationId}
            />
          ) : relativePath && file.error && file.data === null ? (
            <div
              role="alert"
              className="scrollbar-gutter-both flex min-h-0 flex-1 flex-col overflow-auto"
            >
              <div className="my-auto flex shrink-0 flex-col gap-3 px-6 py-6 text-center text-xs leading-relaxed">
                <p className="text-destructive">
                  {file.readError
                    ? filePreviewReadErrorMessage(file.readError)
                    : file.error}
                </p>
                {!isHostFile ? (
                  <p className="text-muted-foreground">
                    Workspace folder:{" "}
                    <code className="break-all font-mono select-all">
                      {cwd}
                    </code>
                    . Check the link's path or locate the file in Files.
                  </p>
                ) : null}
              </div>
            </div>
          ) : relativePath && file.data === null ? (
            <div className="flex min-h-0 flex-1 items-center justify-center">
              <Spinner size="lg" />
            </div>
          ) : relativePath && file.data ? (
            isMarkdown && renderMarkdown ? (
              <RenderedMarkdownSurface
                key={relativePath}
                cwd={cwd}
                relativePath={relativePath}
                threadRef={threadRef}
                contents={file.data.text}
                workspaceMutationId={workspaceMutationId}
              />
            ) : tableDelimiter && renderTable ? (
              <DelimitedTablePreview
                key={relativePath}
                name={relativePath}
                text={file.data.text}
                delimiter={tableDelimiter}
              />
            ) : (
              <SourceFilePreview
                name={relativePath}
                text={file.data.text}
                cacheKey={projectFileCacheKey(
                  cwd,
                  relativePath,
                  file.data.text,
                )}
                onPostRender={onFilePostRender}
              />
            )
          ) : null}
        </div>
        {showExplorer ? (
          <aside
            className={cn(
              "flex min-h-0 shrink-0 bg-background",
              previewPath
                ? "w-[min(22rem,46%)] min-w-64 border-l border-border"
                : "min-w-0 flex-1",
            )}
          >
            <FileBrowserPanel
              key={`${hostFolderPath ?? cwd}`}
              cwd={hostFolderPath ?? cwd}
              projectName={hostFolderPath ?? projectName}
              hostFolder={hostFolderPath !== null}
              selectedPath={
                hostFolderPath === null
                  ? relativePath
                  : trailChildOf(
                      hostFolderPath,
                      breadcrumbTrail ?? hostFolderPath,
                    )
              }
              selectedPathRevealId={revealRequestId}
              onOpenFile={onOpenFile}
              workspaceMutationId={workspaceMutationId}
              {...(previewPath && !isMedia && !isPdf
                ? { onRefreshSelectedFile: file.refresh }
                : {})}
            />
          </aside>
        ) : null}
      </div>
    </div>
  );
}
