import { formatFilePathForClipboard } from "~/model/mediaActions";
import { mediaUnavailableText } from "~/lib/mediaUnavailable";
import { MarkdownFindContext, findRevealRef } from "./chat/markdownFindContext";
import {
  buildFileLinkParentSuffixByPath,
  fileLinkLabel,
  splitFilePathPosition,
} from "@bb-box/agents-shared/fileLinks";
import {
  isWindowsDrivePathHref,
  normalizeMarkdownLinkDestination,
  extractInlineCodeSpans,
  extractMarkdownLinkHrefs,
  inlineCodeFilePathCandidate,
} from "@bb-box/agents-shared/markdownLinks";
import { isHostPath } from "@bb-box/agents-shared/path";
import { usePullRequestLinking } from "~/hooks/usePullRequestLinking";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
} from "@bb-box/agents-shared/types";
import {
  CHAT_MARKDOWN_REMARK_PLUGINS,
  CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS,
  CHAT_MARKDOWN_REHYPE_PLUGINS_AFTER_RAW,
  CHAT_MARKDOWN_REHYPE_PLUGINS_BEFORE_RAW,
} from "@bb-box/agents-shared/markdownPipeline";
import {
  loadRawHtmlSupport,
  mayHaveRawHtml,
  rawHtmlSupportLoaded,
  rehypeRawWhenLoaded,
} from "../lib/rawHtmlMarkdown"; // agents
import {
  COMPOSER_CONTEXT_CLIPBOARD_MIME,
  encodeComposerContextClipboardHtml,
} from "@bb-box/agents-shared/composerContextClipboard";
import {
  ChevronRightIcon,
  CodeIcon,
  FileSpreadsheetIcon,
  FileTextIcon,
  GlobeIcon,
  ImageIcon,
  InfoIcon,
  LightbulbIcon,
  MailIcon,
  MessageSquareIcon,
  MessageSquareWarningIcon,
  OctagonAlertIcon,
  PlayIcon,
  PresentationIcon,
  SparklesIcon,
  TriangleAlertIcon,
  WorkflowIcon,
  WrapTextIcon,
  type AppIcon,
} from "~/lib/icons";
import { Check, Copy, Maximize2, Minimize2 } from "~/lib/iconNodes";
import {
  AuthPreviewOperateScope,
  type AssetResource,
  type ScopedThreadRef,
  type ServerProviderSkill,
} from "@bb-box/agents-shared/types";
import type { PullRequestKey } from "@bb-box/agents-client/pullRequestLinks";
import { faviconUrlForOrigin } from "@bb-box/agents-shared/favicon";
import { githubMediaFetchUrl } from "@bb-box/agents-shared/githubMedia";
import {
  codexArtifactTemplatePresentationLabel,
  type CodexArtifactTemplate,
  type CodexArtifactTemplateKind,
} from "@bb-box/agents-shared/codexArtifactTemplates";
import {
  classifyMarkdownImageSource,
  markdownImageSourceFragment,
} from "~/model/markdownImages";
import { mediaFileReference, mediaUrlReference } from "~/model/mediaReference";
import {
  mediaKindFromPath,
  mediaMimeTypeFromExtension,
} from "@bb-box/agents-shared/filePreview";
import React, {
  Children,
  Suspense,
  type CSSProperties,
  type ComponentProps,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  isValidElement,
  use,
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  Components,
  ExtraProps as ReactMarkdownExtraProps,
  Options as ReactMarkdownOptions,
} from "react-markdown";
import ReactMarkdown from "react-markdown";
import { toHtml } from "hast-util-to-html";
import { createIncrementalMarkdownPlugin } from "../markdown-incremental";
import { defaultUrlTransform } from "react-markdown";
import { parseAssistantCitationHref } from "@bb-box/agents-shared/assistantCitations";
import { parseComposerContextHref } from "@bb-box/agents-shared/composerContextReferences";
import { parseThreadLinkHref } from "@bb-box/agents-shared/threadLinks";
import { AssistantCitationChip } from "./chat/AssistantCitationChip";
import { MarkdownThreadLink } from "./chat/MarkdownThreadLink";
import { mathKind } from "@bb-box/agents-shared/markdownMath";
import remarkMath from "remark-math";
import {
  artifactTemplateFromHastProperties,
  renderCodexInlineDirectivesAsMarkdown,
} from "@bb-box/agents-shared/codexMarkdownDirectives";
import { renderSkillInlineMarkdownChildren } from "./chat/SkillInlineText";
import { MarkdownMath } from "./chat/MarkdownMath";
import {
  resolveMarkdownMediaPreview,
  type ExpandedImagePreview,
} from "./chat/ExpandedImagePreview";
import { ExpandedImageDialog } from "./chat/ExpandedImageDialog";
import {
  markdownImageGallery,
  markdownImageItems,
} from "./chat/markdownImageGallery";
import { recallImageSize, rememberImageSize } from "../lib/imageSizeMemory";
import { MediaVideoPlayer } from "./media/MediaVideoPlayer";
import { MediaActions, type MediaActionSource } from "./media/MediaActions";
import { resolveProtocolRelativeMediaUrl } from "./media/mediaContent";
import { WorkspaceEntryTooltip } from "./chat/WorkspaceEntryIcon";
import { FileTagChipContent } from "./chat/FileTagChip";
import { PierreEntryIcon } from "./chat/PierreEntryIcon";
import {
  resolveExternalWebLinkHost,
  showExternalLinkContextMenu,
} from "./chat/externalLinkContextMenu";
import { Button } from "@astryxdesign/core/Button";
import { DropdownMenu } from "@astryxdesign/core/DropdownMenu";
import { IconButton } from "@astryxdesign/core/IconButton";
import { LazyTooltip } from "./common/LazyTooltip";
import { MorphIcon } from "~/components/MorphIcon";
import { ContextChip } from "./ContextChip";
import { stackedThreadToast, toastManager } from "~/toasts";
import { resolveDiffThemeName, type DiffThemeName } from "../lib/diffRendering";
import { fnv1a32 } from "../lib/diffRendering";
import { LRUCache } from "../lib/lruCache";
import { getSyntaxHighlighterPromise } from "../lib/syntaxHighlighting";
import { GitHubIcon } from "./Icons";
import { withLineIndents } from "../lib/codeLineIndent";
import { createIncrementalHighlightedDocument } from "../lib/incrementalHighlighting";
import { HighlightedCodeLines } from "./chat/HighlightedCodeLines";
import { RenderErrorBoundary } from "./RenderErrorBoundary";
import { MermaidDiagram } from "./chat/MermaidDiagram";
import { useRenderedAppearance } from "../hooks/useTheme";
import { getClientSettings, useClientSettings } from "../hooks/useSettings";
import {
  chatMarkdownClipboardPayload,
  serializeTableElementToCsv,
  serializeTableElementToMarkdown,
} from "../markdown-clipboard";
import {
  resolveInlineCodeFileLinkMeta,
  resolveMarkdownFileLinkMeta,
  rewriteMarkdownFileUriHref,
  type MarkdownFileLinkMeta,
} from "../markdown-links";
import {
  markdownFileCopyPaths,
  resolveMarkdownFileHostPath,
} from "../markdownFileHostPath";
import { isMarkdownFileLinkLabel } from "@bb-box/agents-shared/markdownLinks";
import { readLocalApi } from "../localApi";
import {
  MISSING_FILE_ACCESS_MESSAGE,
  useAssetUrlRefresh,
  useAssetUrlState,
} from "../assets/assetUrls";
import { cn } from "../lib/utils";
import { useRightPanelStore } from "../rightPanelStore";
import { readThreadShell } from "../state/entities";
import { pageLink } from "../state/pages";
import {
  readEnvironmentScope,
  readPreparedConnection,
  useEnvironmentScope,
  usePreparedConnection,
} from "../state/session";
import { useAtomQueryRunner } from "../state/use-atom-query-runner";
import { projectEnvironment } from "../state/projects";
import {
  claimWorkspaceBasenameLookup,
  needsWorkspaceBasenameLookup,
  pickWorkspaceBasenameMatch,
  stripRepeatedWorkspacePrefix,
  WORKSPACE_BASENAME_LOOKUP_LIMIT,
} from "../workspaceBasenameLookup";
import { parseChangeRequestUrl } from "~/lib/openPullRequestLink";
import { observeResize } from "~/lib/observeResize";
import { useOpenLink } from "../browser/useOpenLink";
import { writeTextToClipboard } from "../hooks/useCopyToClipboard";

interface ChatMarkdownProps {
  /** Compact markdown transforms remove blocks before rendering inside a label. */
  inline?: boolean;
  text: string;
  cwd: string | undefined;
  threadRef?: ScopedThreadRef | undefined;
  /** Lets markdown outside a thread reach the server for its files, links and media. */
  serverContext?: boolean;
  pullRequestPanelRef?: ScopedThreadRef | undefined;
  onTaskListChange?:
    | ((input: { markerOffset: number; checked: boolean }) => void)
    | undefined;
  isStreaming?: boolean;
  skills?: ReadonlyArray<Pick<ServerProviderSkill, "name" | "displayName">>;
  className?: string;
  lineBreaks?: boolean;
  parseRawHtml?: boolean;
  onUseArtifactTemplate?:
    | ((template: CodexArtifactTemplate) => void)
    | undefined;
  onRunShellCommand?: ((command: string) => void) | undefined;
  imageBaseDir?: string | undefined;
  workspaceMutationId?: string | null | undefined;
  onImageExpand?: ((preview: ExpandedImagePreview) => void) | undefined;
  extraRemarkPlugins?: NonNullable<ReactMarkdownOptions["remarkPlugins"]>;
  renderContextReference?:
    | ((reference: ChatMarkdownContextReference) => ReactNode)
    | undefined;
  /** Loads GitHub-hosted media through `cwd`'s GitHub credential, which a private repository's
      uploads need; without it those images and videos load unauthenticated and 404. */
  githubMedia?: boolean | undefined;
  headingLevelOffset?: number | undefined;
}

export interface ChatMarkdownContextReference {
  kind: string;
  contextId: string;
  label: string;
}

export function markdownFileCopyMenuItems({
  targetPath,
  workspaceRelativePath,
}: Pick<MarkdownFileLinkMeta, "targetPath" | "workspaceRelativePath">) {
  const items = [
    {
      id: "copy-full",
      label: "Copy full path",
      value: targetPath,
      title: "Full path",
    },
  ];
  if (workspaceRelativePath !== null) {
    const position = targetPath.slice(
      splitFilePathPosition(targetPath).path.length,
    );
    items.unshift({
      id: "copy-relative",
      label: "Copy relative path",
      value: `${workspaceRelativePath}${position}`,
      title: "Relative path",
    });
  }
  return items;
}

const EMPTY_MARKDOWN_SKILLS: ReadonlyArray<
  Pick<ServerProviderSkill, "name" | "displayName">
> = [];
const EMPTY_REMARK_PLUGINS: NonNullable<ReactMarkdownOptions["remarkPlugins"]> =
  [];

const ARTIFACT_TEMPLATE_ICON_BY_KIND = {
  document: FileTextIcon,
  presentation: PresentationIcon,
  spreadsheet: FileSpreadsheetIcon,
  site: GlobeIcon,
  "google-docs": FileTextIcon,
  "google-slides": PresentationIcon,
  "google-sheets": FileSpreadsheetIcon,
  image: ImageIcon,
  email: MailIcon,
  slack: MessageSquareIcon,
} satisfies Record<CodexArtifactTemplateKind, AppIcon>;

function CodexArtifactTemplateCard(props: {
  readonly template: CodexArtifactTemplate;
  readonly onUse?: ((template: CodexArtifactTemplate) => void) | undefined;
}) {
  const Icon = ARTIFACT_TEMPLATE_ICON_BY_KIND[props.template.artifactKind];
  const presentationLabel = codexArtifactTemplatePresentationLabel(
    props.template.artifactKind,
  );

  return (
    <div
      role="group"
      aria-label={`${props.template.displayName} template`}
      data-chat-markdown-artifact-template
      className="my-[0.65rem] flex w-full min-w-0 items-center gap-3 rounded-xl border border-border/70 bg-card/60 px-3 py-2.5 text-foreground shadow-xs"
      data-artifact-kind={props.template.artifactKind}
      data-markdown-copy={`${props.template.displayName} (${presentationLabel})\n\n`}
      data-skill-name={props.template.skillName}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span className="relative flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-background text-muted-foreground shadow-xs">
          <Icon aria-hidden className="size-5" />
          <span className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-full border border-background bg-primary text-primary-foreground shadow-xs">
            <SparklesIcon aria-hidden className="size-2.5" />
          </span>
        </span>
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-foreground">
            {props.template.displayName}
          </div>
          <div className="text-xs text-muted-foreground">
            {presentationLabel}
          </div>
        </div>
      </div>
      {props.onUse ? (
        <Button
          label="Use template"
          data-thread-find-ignore
          size="sm"
          variant="secondary"
          className="shrink-0"
          onClick={() => props.onUse?.(props.template)}
        />
      ) : null}
    </div>
  );
}

const CODE_FENCE_LANGUAGE_REGEX = /(?:^|\s)language-([^\s]+)/;
const WINDOWS_DRIVE_PATH_REGEX = /^[A-Za-z]:[\\/]/;
const MAX_HIGHLIGHT_CACHE_ENTRIES = 500;
const MAX_HIGHLIGHT_CACHE_MEMORY_BYTES = 50 * 1024 * 1024;

interface MarkdownActionFailureContext {
  readonly operation: string;
  readonly target?: string;
  readonly format?: "markdown" | "csv";
  readonly language?: string;
  readonly fenceTitle?: string;
  readonly copyTarget?: string;
}

function reportMarkdownActionFailure(
  context: MarkdownActionFailureContext,
  cause: unknown,
): void {
  console.error("[chat-markdown] action failed", context, cause);
}

const highlightedCodeCache = new LRUCache<string>(
  MAX_HIGHLIGHT_CACHE_ENTRIES,
  MAX_HIGHLIGHT_CACHE_MEMORY_BYTES,
);

function findTaskListMarkerOffset(
  markdown: string,
  listItemStart: number,
): number | null {
  const firstLineEnd = markdown.indexOf("\n", listItemStart);
  const firstLine = markdown.slice(
    listItemStart,
    firstLineEnd === -1 ? markdown.length : firstLineEnd,
  );
  const match = firstLine.match(/^(?:\s*(?:[-+*]|\d+[.)])\s+)(\[[ xX]\])/);
  if (!match?.[1]) return null;
  return listItemStart + firstLine.indexOf(match[1]);
}

function orderedListGutterStyle(
  itemCount: number,
  start: unknown,
): { "--list-gutter": string } | undefined {
  const parsedStart = Number.parseInt(String(start ?? 1), 10);
  const firstNumber = Number.isNaN(parsedStart) ? 1 : parsedStart;
  const lastNumber = firstNumber + Math.max(itemCount - 1, 0);
  const markerWidth = Math.max(
    String(firstNumber).length,
    String(lastNumber).length,
  );
  if (markerWidth <= 1) return undefined;
  return { "--list-gutter": `${markerWidth + 2}ch` };
}

const GITHUB_ALERT_PRESENTATIONS: Record<
  string,
  {
    label: string;
    Icon: typeof InfoIcon;
    borderClassName: string;
    titleClassName: string;
  }
> = {
  note: {
    label: "Note",
    Icon: InfoIcon,
    borderClassName: "border-border",
    titleClassName: "text-foreground",
  },
  tip: {
    label: "Tip",
    Icon: LightbulbIcon,
    borderClassName: "border-emerald-500/70",
    titleClassName: "text-emerald-600 dark:text-emerald-400",
  },
  important: {
    label: "Important",
    Icon: MessageSquareWarningIcon,
    borderClassName: "border-purple-500/70",
    titleClassName: "text-purple-600 dark:text-purple-400",
  },
  warning: {
    label: "Warning",
    Icon: TriangleAlertIcon,
    borderClassName: "border-amber-500/70",
    titleClassName: "text-amber-600 dark:text-amber-500",
  },
  caution: {
    label: "Caution",
    Icon: OctagonAlertIcon,
    borderClassName: "border-red-500/70",
    titleClassName: "text-red-600 dark:text-red-400",
  },
};

function extractFenceLanguage(className: string | undefined): string {
  const match = className?.match(CODE_FENCE_LANGUAGE_REGEX);
  const raw = match?.[1] ?? "text";
  // Shiki doesn't bundle a gitignore grammar; ini is a close match (#685)
  return raw === "gitignore" ? "ini" : raw;
}

const FENCE_TITLE_ATTR_REGEX =
  /(?:^|\s)(?:title|file(?:name)?)=(?:"([^"]+)"|'([^']+)'|(\S+))/i;
const FENCE_FILENAME_TOKEN_REGEX = /^[\w@][\w@./-]*\.[A-Za-z0-9]+$/;

function extractFenceTitle(meta: string | undefined): string | null {
  if (!meta) return null;
  const attrMatch = FENCE_TITLE_ATTR_REGEX.exec(meta);
  const attrTitle = attrMatch?.[1] ?? attrMatch?.[2] ?? attrMatch?.[3];
  if (attrTitle) return attrTitle;
  return (
    meta
      .split(/\s+/)
      .find((candidate) => FENCE_FILENAME_TOKEN_REGEX.test(candidate)) ?? null
  );
}

function extractPreCodeMeta(node: unknown): string | undefined {
  const children = (
    node as
      | {
          children?: Array<{
            type?: string;
            tagName?: string;
            data?: { meta?: unknown };
            properties?: { dataCodeMeta?: unknown };
          }>;
        }
      | undefined
  )?.children;
  const codeNode = children?.find(
    (child) => child?.type === "element" && child.tagName === "code",
  );
  const meta = codeNode?.properties?.dataCodeMeta ?? codeNode?.data?.meta;
  return typeof meta === "string" && meta.trim().length > 0
    ? meta.trim()
    : undefined;
}

function isClosedCodeFence(
  node: ReactMarkdownExtraProps["node"],
  text: string,
  code: string,
): boolean {
  const start = node?.position?.start.offset;
  const end = node?.position?.end.offset;
  if (start === undefined || end === undefined) return false;
  const source = text.slice(start, end);
  const opening = /^(?:`{3,}|~{3,})/.exec(source)?.[0];
  // One class for the blockquote prefix: nested quantifiers here backtrack
  // exponentially on code lines that start with many `> ` markers.
  const closing = /(?:^|\n)[ \t>]*(`{3,}|~{3,})[ \t\r]*$/.exec(source)?.[1];
  return (
    // Only a real closer is omitted from parsed code. A CRLF stream cut after
    // CR must not count as an extra source line.
    opening !== undefined &&
    closing !== undefined &&
    opening[0] === closing[0] &&
    closing.length >= opening.length &&
    source.replace(/\r$/, "").split(/\r\n|\r|\n/).length >
      code.split(/\r\n|\r|\n/).length
  );
}

function nodeToPlainText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map((child) => nodeToPlainText(child)).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return nodeToPlainText(node.props.children);
  }
  return "";
}

function extractCodeBlock(
  children: ReactNode,
): { className: string | undefined; code: string } | null {
  const childNodes = Children.toArray(children);
  if (childNodes.length !== 1) {
    return null;
  }

  const onlyChild = childNodes[0];
  if (
    !isValidElement<{
      className?: string;
      children?: ReactNode;
      node?: { tagName?: string };
    }>(onlyChild)
  ) {
    return null;
  }
  // With a custom `code` component the child's type is that component, not
  // the "code" tag — the hast node react-markdown attaches still names it.
  if (onlyChild.type !== "code" && onlyChild.props.node?.tagName !== "code") {
    return null;
  }

  return {
    className: onlyChild.props.className,
    code: nodeToPlainText(onlyChild.props.children),
  };
}

function createHighlightCacheKey(
  code: string,
  language: string,
  themeName: DiffThemeName,
): string {
  return `${fnv1a32(code).toString(36)}:${code.length}:${language}:${themeName}`;
}

function estimateHighlightedSize(html: string, code: string): number {
  return Math.max(html.length * 2, code.length * 3);
}

function readInitialWordWrapSetting(): boolean {
  return getClientSettings().wordWrap;
}

/**
 * Whether any cell is clipped in the unwrapped layout. Only then does the wrap
 * toggle change anything, so short tables hide it. Measures with the container
 * briefly unwrapped and restores it before the browser paints.
 */
function tableHasClippedCells(
  container: HTMLElement,
  table: HTMLTableElement,
): boolean {
  const viewport = table.closest<HTMLElement>(
    '[data-slot="scroll-area-viewport"]',
  );
  const scrollLeft = viewport?.scrollLeft ?? 0;
  const previous = container.dataset.expanded;
  container.dataset.expanded = "false";
  try {
    for (const row of table.rows) {
      for (const cell of row.cells) {
        if (cell.scrollWidth > cell.clientWidth) return true;
      }
    }
    return false;
  } finally {
    if (previous === undefined) delete container.dataset.expanded;
    else container.dataset.expanded = previous;
    // The unwrapped layout can be narrower and clamp a sideways scroll.
    if (viewport && scrollLeft > 0) viewport.scrollLeft = scrollLeft;
  }
}

function MarkdownTable({
  children,
  streamedSource,
  ...props
}: React.ComponentProps<"table"> & {
  /** The table's markdown while its message streams; `undefined` once the message is done. */
  streamedSource?: string | undefined;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const [expanded, setExpanded] = useState(readInitialWordWrapSetting);
  const [hasClippedCells, setHasClippedCells] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const expandLabel = expanded ? "Collapse table cells" : "Expand table cells";
  const copyLabel = copied ? "Copied" : "Copy table";

  // Measuring unwraps the table and lays it out twice, so it runs only when that can change the
  // answer: once as the table mounts, when its size changes, and, while its message streams,
  // when its markdown grows, since a streamed cell can grow until it clips while the table keeps
  // its size. A finished message's table that renders again with the same size is not measured.
  useLayoutEffect(() => {
    const container = containerRef.current;
    const table = tableRef.current;
    if (!container || !table) return;
    setHasClippedCells(tableHasClippedCells(container, table));
    // The layout the browser does next anyway; the observer's first size, if the same, is skipped.
    let mountedSize: DOMRect | null = table.getBoundingClientRect();
    return observeResize(table, (entries) => {
      const box = entries[entries.length - 1]?.borderBoxSize[0];
      const sameAsMounted =
        mountedSize !== null &&
        box !== undefined &&
        box.inlineSize === mountedSize.width &&
        box.blockSize === mountedSize.height;
      mountedSize = null;
      if (sameAsMounted) return;
      setHasClippedCells(tableHasClippedCells(container, table));
    });
  }, []);

  const measuredSourceRef = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const container = containerRef.current;
    const table = tableRef.current;
    if (streamedSource === undefined || !container || !table) return;
    if (measuredSourceRef.current === undefined) {
      // Measured as it mounted.
      measuredSourceRef.current = streamedSource;
      return;
    }
    if (measuredSourceRef.current === streamedSource) return;
    measuredSourceRef.current = streamedSource;
    setHasClippedCells(tableHasClippedCells(container, table));
  }, [streamedSource]);

  const handleCopy = (format: "markdown" | "csv") => {
    const table = containerRef.current?.querySelector("table");
    if (
      !table ||
      typeof navigator === "undefined" ||
      navigator.clipboard == null
    ) {
      return;
    }
    const text =
      format === "markdown"
        ? serializeTableElementToMarkdown(table)
        : serializeTableElementToCsv(table);
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        if (copiedTimerRef.current != null) {
          clearTimeout(copiedTimerRef.current);
        }
        setCopied(true);
        copiedTimerRef.current = setTimeout(() => {
          setCopied(false);
          copiedTimerRef.current = null;
        }, 1200);
      })
      .catch((cause) => {
        reportMarkdownActionFailure({ operation: "copy-table", format }, cause);
      });
  };

  useEffect(
    () => () => {
      if (copiedTimerRef.current != null) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    },
    [],
  );

  return (
    <div
      ref={containerRef}
      className="chat-markdown-table-container group/table"
      data-expanded={expanded ? "true" : "false"}
    >
      <div className="chat-markdown-table-scroll w-full max-w-full overflow-x-auto">
        <table ref={tableRef} {...props}>
          {children}
        </table>
      </div>
      {/* agents: the table's actions show where the pointer is, as a code block's do. */}
      <div
        className="mt-0.5 flex items-center justify-between opacity-0 transition-opacity duration-150 select-none group-hover/table:opacity-100 focus-within:opacity-100 has-aria-expanded:opacity-100 pointer-coarse:opacity-100"
        {...THREAD_FIND_IGNORE_PROPS}
      >
        {hasClippedCells ? (
          <LazyTooltip content={expandLabel}>
            <IconButton
              label={expandLabel}
              size="sm"
              aria-pressed={expanded}
              variant={expanded ? "secondary" : "ghost"}
              onClick={() => setExpanded((value) => !value)}
              icon={
                <MorphIcon
                  className="size-3.5"
                  icon={expanded ? Minimize2 : Maximize2}
                />
              }
            />
          </LazyTooltip>
        ) : (
          <span />
        )}
        <DropdownMenu
          presentation="adaptive"
          alignment="end"
          hasChevron={false}
          menuWidth="max-content"
          renderTrigger={(triggerProps) => (
            <LazyTooltip content={copyLabel}>
              <IconButton
                {...triggerProps}
                label={copyLabel}
                variant="ghost"
                size="sm"
                icon={
                  <MorphIcon
                    className="size-3.5"
                    icon={copied ? Check : Copy}
                  />
                }
              />
            </LazyTooltip>
          )}
          items={[
            {
              label: "Copy as Markdown",
              onClick: () => handleCopy("markdown"),
            },
            { label: "Copy as CSV", onClick: () => handleCopy("csv") },
          ]}
        />
      </div>
    </div>
  );
}

function MarkdownDetails({
  children,
  open = false,
}: Pick<React.ComponentProps<"details">, "children" | "open">) {
  const [isOpen, setIsOpen] = useState(open);
  const searching = use(MarkdownFindContext);
  const expanded = isOpen;
  const revealForFind = () => setIsOpen(true);
  // A closed panel mounts when find starts, so it listens for `beforematch` here.
  const revealRef = findRevealRef(revealForFind);
  const childNodes = Children.toArray(children);
  const summaryIndex = childNodes.findIndex(
    (child) => isValidElement(child) && child.type === "summary",
  );
  const summaryNode = summaryIndex >= 0 ? childNodes[summaryIndex] : null;
  const summary =
    isValidElement<{ children?: ReactNode }>(summaryNode) &&
    summaryNode.props.children
      ? summaryNode.props.children
      : "Details";
  const content = childNodes.filter((_, index) => index !== summaryIndex);

  const contentId = useId();
  // Closed, the content is not drawn, except while find runs: then it stays in the page as
  // `hidden="until-found"`, so a match inside can be counted and opens it when selected.
  const mountContent = expanded || searching;
  const hiddenUntilFoundRef = (element: HTMLDivElement | null) => {
    if (!element) return;
    if (expanded) element.removeAttribute("hidden");
    else element.setAttribute("hidden", "until-found");
  };

  return (
    <div
      className="my-2 border-y border-border"
      data-markdown-details=""
      data-markdown-details-open={expanded ? "true" : "false"}
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={mountContent ? contentId : undefined}
        onClick={() => setIsOpen((value) => !value)}
        className="flex w-full cursor-pointer items-center gap-2 rounded-md py-2 text-left text-sm font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring aria-expanded:[&_svg]:rotate-90"
        data-markdown-details-summary=""
      >
        <ChevronRightIcon
          className="size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none"
          aria-hidden
        />
        <span>{summary}</span>
      </button>
      {mountContent ? (
        <div
          id={contentId}
          ref={(element) => {
            hiddenUntilFoundRef(element);
            return revealRef(element);
          }}
        >
          <div
            className="pb-3 ps-6 text-foreground"
            data-markdown-details-content=""
          >
            {content}
          </div>
        </div>
      ) : null}
    </div>
  );
}

const THREAD_FIND_IGNORE_PROPS = {
  "data-thread-find-ignore": "",
} as React.HTMLAttributes<HTMLDivElement>;

export function MarkdownCodeBlockFrame({
  as: Wrapper = "div",
  language,
  fenceTitle,
  theme,
  wrapped = true,
  title,
  actions,
  headerProps,
  children,
}: {
  as?: React.ElementType;
  language: string;
  fenceTitle: string | null;
  theme: "light" | "dark";
  wrapped?: boolean;
  title?: React.ReactNode;
  actions?: React.ReactNode;
  headerProps?: React.HTMLAttributes<HTMLDivElement>;
  children: React.ReactNode;
}) {
  // agents: a block with no language keeps its actions in its top corner, beside the first
  // line of code (index.css keeps that line clear of the corner). Any other has a slim header
  // row: its language (or its file, or a control: the composer's language picker), then its
  // actions.
  // A block fenced with no language is "text" to the highlighter, which is no news to a reader.
  const label = language === "text" ? "" : language;
  // agents: as BB's, a block with a language names it in a header row of its own, its copy at
  // the row's end; a block with none keeps its actions in the corner.
  const cornerLabel = title === undefined && !fenceTitle && label === "";
  return (
    <Wrapper
      className="chat-markdown-codeblock group/codeblock relative my-[0.65rem] overflow-hidden rounded-(--radius-element) border border-(--border-seam) bg-(--codeblock-background) leading-snug"
      data-language={language}
      data-wrap={wrapped ? "true" : "false"}
      data-corner-label={cornerLabel ? "true" : undefined}
      style={
        cornerLabel
          ? ({ "--codeblock-label-ch": label.length } as React.CSSProperties)
          : undefined
      }
    >
      <div
        {...headerProps}
        className={cn(
          "chat-markdown-codeblock-header flex items-center gap-2 select-none",
          cornerLabel
            ? // The fill comes with the actions (under the pointer, or always on touch), so they
              // are read over a long first line; at rest the label alone stands in the corner.
              "absolute top-1 right-1 z-1 h-7 flex-row-reverse rounded-md pr-2 pl-1 group-hover/codeblock:bg-(--codeblock-background) focus-within:bg-(--codeblock-background) pointer-coarse:bg-(--codeblock-background)"
            : "h-8 justify-between pr-1 pl-3.5",
          headerProps?.className,
        )}
      >
        {title ?? (
          <span
            className={cn(
              "inline-flex min-w-0 items-center gap-1.5 text-2xs",
              fenceTitle
                ? "font-mono"
                : "font-sans font-medium tracking-[0.04em] text-muted-foreground",
            )}
          >
            <MarkdownCodeBlockTitleContent
              fenceTitle={fenceTitle}
              language={label}
              theme={theme}
            />
          </span>
        )}
        {/* agents: the block's actions show where the pointer is, as a message's do. */}
        <span
          className={cn(
            "flex items-center transition-opacity duration-150",
            cornerLabel &&
              "opacity-0 group-hover/codeblock:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100",
          )}
        >
          {actions}
        </span>
      </div>
      {children}
    </Wrapper>
  );
}

function MarkdownCodeBlockTitleContent({
  fenceTitle,
  language,
  theme,
}: {
  fenceTitle: string | null;
  language: string;
  theme: "light" | "dark";
}) {
  if (fenceTitle) {
    return (
      <>
        <PierreEntryIcon
          pathValue={fenceTitle}
          kind="file"
          theme={theme}
          className="size-3.5"
        />
        <span className="truncate">{fenceTitle}</span>
      </>
    );
  }

  // agents: a code block says its language in words, quietly; the file-type badge was the
  // loudest thing in a reply.
  return language === "" ? null : (
    <span className="truncate uppercase">{language}</span>
  );
}

function MarkdownCodeBlock({
  code,
  language,
  fenceTitle,
  theme,
  onRunShellCommand,
  isStreaming,
  viewToggle,
  canWrap = true,
  diagram = false,
  children,
}: {
  code: string;
  language: string;
  fenceTitle: string | null;
  theme: "light" | "dark";
  onRunShellCommand?: ((command: string) => void) | undefined;
  isStreaming: boolean;
  viewToggle?: ReactNode;
  canWrap?: boolean;
  diagram?: boolean;
  children: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const [wrapped, setWrapped] = useState(readInitialWordWrapSetting);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wrapLabel = wrapped ? "Disable line wrap" : "Wrap lines";
  const copyLabel = copied ? "Copied" : "Copy code";
  const command = code.trim();
  const canRun =
    onRunShellCommand !== undefined &&
    !isStreaming &&
    /^(?:sh|bash|zsh|fish|shell|powershell|pwsh)$/.test(language) &&
    code.endsWith("\n") &&
    command.length > 0 &&
    !command.endsWith("\\") &&
    // Control and invisible format characters (bidi overrides, zero-width) can
    // make the rendered command differ from what the terminal would receive.
    !/[\p{Cc}\p{Cf}]/u.test(code.slice(0, -1));

  const handleCopy = () => {
    if (typeof navigator === "undefined" || navigator.clipboard == null) {
      return;
    }
    void navigator.clipboard
      .writeText(code)
      .then(() => {
        if (copiedTimerRef.current != null) {
          clearTimeout(copiedTimerRef.current);
        }
        setCopied(true);
        copiedTimerRef.current = setTimeout(() => {
          setCopied(false);
          copiedTimerRef.current = null;
        }, 1200);
      })
      .catch((cause) => {
        reportMarkdownActionFailure(
          {
            operation: "copy-code-block",
            language,
            ...(fenceTitle ? { fenceTitle } : {}),
          },
          cause,
        );
      });
  };

  useEffect(
    () => () => {
      if (copiedTimerRef.current != null) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    },
    [],
  );

  const copyButton = (
    <LazyTooltip content={copyLabel}>
      <IconButton
        label={copyLabel}
        variant="ghost"
        size="sm"
        onClick={handleCopy}
        icon={<MorphIcon className="size-3.5" icon={copied ? Check : Copy} />}
      />
    </LazyTooltip>
  );

  if (diagram) {
    return (
      <div
        className="my-[0.65rem] border border-transparent"
        data-language={language}
      >
        <div className="flex items-center justify-end gap-0.5 pt-1.5 pr-1.5 select-none">
          {viewToggle}
          {copyButton}
        </div>
        {children}
      </div>
    );
  }

  return (
    <MarkdownCodeBlockFrame
      language={language}
      fenceTitle={fenceTitle}
      theme={theme}
      wrapped={wrapped}
      headerProps={THREAD_FIND_IGNORE_PROPS}
      actions={
        <span
          className="flex items-center gap-0.5"
          role="toolbar"
          aria-label="Code block actions"
        >
          {canWrap ? (
            <LazyTooltip content={wrapLabel}>
              <IconButton
                label={wrapLabel}
                size="sm"
                aria-pressed={wrapped}
                variant={wrapped ? "secondary" : "ghost"}
                onClick={() => setWrapped((value) => !value)}
                icon={<WrapTextIcon className="size-3.5" />}
              />
            </LazyTooltip>
          ) : null}
          {canRun ? (
            <IconButton
              label="Run in terminal"
              tooltip="Run in terminal"
              variant="ghost"
              size="sm"
              onClick={() => onRunShellCommand(command)}
              icon={<PlayIcon className="size-3.5" />}
            />
          ) : null}
          {viewToggle}
          {copyButton}
        </span>
      }
    >
      {children}
    </MarkdownCodeBlockFrame>
  );
}

function MarkdownMermaidCodeBlock({
  code,
  fenceTitle,
  theme,
  isStreaming,
  onExpand,
  children,
}: {
  code: string;
  fenceTitle: string | null;
  theme: "light" | "dark";
  isStreaming: boolean;
  onExpand: (imageUrl: string) => void;
  children: ReactNode;
}) {
  const [showCode, setShowCode] = useState(false);
  const searching = use(MarkdownFindContext);
  const revealSource = () => setShowCode(true);
  const sourceRevealRef = findRevealRef(revealSource);
  const showDiagram = !showCode && !isStreaming && code.trim().length > 0;
  const toggleLabel = showCode ? "Show diagram" : "Show code";
  return (
    <MarkdownCodeBlock
      code={code}
      language="mermaid"
      fenceTitle={fenceTitle}
      theme={theme}
      isStreaming={isStreaming}
      canWrap={!showDiagram}
      diagram={showDiagram}
      viewToggle={
        isStreaming ? null : (
          <LazyTooltip content={toggleLabel}>
            <IconButton
              label={toggleLabel}
              variant="ghost"
              size="sm"
              onClick={() => setShowCode((value) => !value)}
              icon={
                showCode ? (
                  <WorkflowIcon className="size-3.5" />
                ) : (
                  <CodeIcon className="size-3.5" />
                )
              }
            />
          </LazyTooltip>
        )
      }
    >
      {showDiagram ? (
        <RenderErrorBoundary resetKeys={[code, theme]} fallback={children}>
          <Suspense
            fallback={
              <pre className="invisible" aria-hidden>
                {code}
              </pre>
            }
          >
            <MermaidDiagram source={code} theme={theme} onExpand={onExpand} />
          </Suspense>
          {searching ? (
            <pre ref={sourceRevealRef} hidden aria-hidden>
              {code}
            </pre>
          ) : null}
        </RenderErrorBoundary>
      ) : (
        children
      )}
    </MarkdownCodeBlock>
  );
}

interface SuspenseShikiCodeBlockProps {
  className: string | undefined;
  code: string;
  themeName: DiffThemeName;
  isStreaming: boolean;
}

function SuspenseShikiCodeBlock({
  className,
  code,
  themeName,
  isStreaming,
}: SuspenseShikiCodeBlockProps) {
  const [hasStreamed, setHasStreamed] = useState(isStreaming);
  if (isStreaming && !hasStreamed) setHasStreamed(true);
  const language = extractFenceLanguage(className);
  const cacheKey = createHighlightCacheKey(code, language, themeName);
  // Once lines are mounted individually, keep that renderer when streaming
  // finishes so switching to cached HTML cannot clear an existing selection.
  const cachedHighlightedHtml =
    !isStreaming && !hasStreamed ? highlightedCodeCache.get(cacheKey) : null;

  if (cachedHighlightedHtml != null) {
    return (
      <div
        className="chat-markdown-shiki"
        dangerouslySetInnerHTML={{ __html: cachedHighlightedHtml }}
      />
    );
  }

  return (
    <UncachedShikiCodeBlock
      code={code}
      language={language}
      themeName={themeName}
      cacheKey={cacheKey}
      isStreaming={isStreaming}
      preserveLines={isStreaming || hasStreamed}
    />
  );
}

interface UncachedShikiCodeBlockProps {
  code: string;
  language: string;
  themeName: DiffThemeName;
  cacheKey: string;
  isStreaming: boolean;
  preserveLines: boolean;
}

function UncachedShikiCodeBlock({
  code,
  language,
  themeName,
  cacheKey,
  isStreaming,
  preserveLines,
}: UncachedShikiCodeBlockProps) {
  const highlighter = use(getSyntaxHighlighterPromise(language));
  const incrementalHighlight = preserveLines
    ? createIncrementalHighlightedDocument(highlighter, language, themeName)
    : null;
  const highlighted = (() => {
    try {
      if (incrementalHighlight) return incrementalHighlight(code);
      return preserveLines
        ? highlighter.codeToHast(code, { lang: language, theme: themeName })
        : highlighter.codeToHtml(code, { lang: language, theme: themeName });
    } catch (error) {
      console.warn(
        `Code highlighting failed for language "${language}", falling back to plain text.`,
        error instanceof Error ? error.message : error,
      );
      return preserveLines
        ? highlighter.codeToHast(code, { lang: "text", theme: themeName })
        : highlighter.codeToHtml(code, { lang: "text", theme: themeName });
    }
  })();

  useEffect(() => {
    if (!isStreaming) {
      const highlightedHtml = withLineIndents(
        typeof highlighted === "string" ? highlighted : toHtml(highlighted),
      );
      highlightedCodeCache.set(
        cacheKey,
        highlightedHtml,
        estimateHighlightedSize(highlightedHtml, code),
      );
    }
  }, [cacheKey, code, highlighted, isStreaming]);

  return typeof highlighted === "string" ? (
    <div
      className="chat-markdown-shiki"
      dangerouslySetInnerHTML={{ __html: withLineIndents(highlighted) }}
    />
  ) : (
    <div className="chat-markdown-shiki">
      <HighlightedCodeLines root={highlighted} />
    </div>
  );
}

interface MarkdownFileLinkProps {
  href: string;
  targetPath: string;
  iconPath: string;
  workspaceRelativePath: string | null;
  panelPath: string | null;
  line?: number | undefined;
  label: string;
  copyMarkdown: string;
  theme: "light" | "dark";
  threadRef?: ScopedThreadRef | undefined;
  onOpenInPanel: (panelPath: string, line: number | undefined) => void;
  resolveCopyPaths: () => Promise<ReturnType<typeof markdownFileCopyPaths>>;
  onOpenMedia?: (() => void) | undefined;
}

const MARKDOWN_FILE_LINK_CLASS_NAME = "chat-markdown-file-link";

function normalizeMarkdownLinkHrefKey(href: string): string {
  const normalizedHref = normalizeMarkdownLinkDestination(href);
  const rewrittenHref =
    rewriteMarkdownFileUriHref(normalizedHref) ?? normalizedHref;
  return WINDOWS_DRIVE_PATH_REGEX.test(rewrittenHref)
    ? rewrittenHref.replaceAll("\\", "/")
    : rewrittenHref;
}

const MARKDOWN_LINK_FAVICON_CLASS_NAME = "block size-full shrink-0 select-none";

const failedFaviconHosts = new Set<string>();

function isGitHubHost(host: string): boolean {
  const hostname = host.toLowerCase();
  return hostname === "github.com" || hostname.endsWith(".github.com");
}

const MarkdownLinkFavicon = memo(function MarkdownLinkFavicon({
  host,
}: {
  host: string;
}) {
  const [failedHost, setFailedHost] = useState<string | null>(null);
  const brandIcon = isGitHubHost(host);
  const faviconUrl = brandIcon ? null : faviconUrlForOrigin(`https://${host}`);
  return (
    <span
      className="ms-[0.25em] me-[0.2em] inline-flex size-[14px] [vertical-align:-0.125em]"
      aria-hidden
    >
      {brandIcon ? (
        <GitHubIcon className={MARKDOWN_LINK_FAVICON_CLASS_NAME} />
      ) : faviconUrl === null ||
        failedHost === host ||
        failedFaviconHosts.has(host) ? (
        <GlobeIcon className={MARKDOWN_LINK_FAVICON_CLASS_NAME} />
      ) : (
        <img
          src={faviconUrl}
          alt=""
          loading="lazy"
          draggable={false}
          className={cn(MARKDOWN_LINK_FAVICON_CLASS_NAME, "rounded-sm")}
          onError={() => {
            failedFaviconHosts.add(host);
            setFailedHost(host);
          }}
        />
      )}
    </span>
  );
});

const CHAT_MARKDOWN_MEDIA_MAX_WIDTH_CLASS_NAME = "max-w-[min(100%,30rem)]";
const CHAT_MARKDOWN_MEDIA_BOUNDS_CLASS_NAME = cn(
  "max-h-[30rem]",
  CHAT_MARKDOWN_MEDIA_MAX_WIDTH_CLASS_NAME,
);
const CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME = "inline-block!";
const CHAT_MARKDOWN_MEDIA_FRAME_CLASS_NAME =
  "rounded-lg border border-border/40";
const CHAT_MARKDOWN_IMAGE_SIZE_CLASS_NAME = cn(
  "h-auto w-auto object-contain",
  CHAT_MARKDOWN_MEDIA_BOUNDS_CLASS_NAME,
);

function markdownImageCopy(
  alt: string,
  src: string,
  title: string | undefined,
): string {
  const escapedAlt = alt
    .replaceAll("\\", "\\\\")
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]");
  const titleSuffix =
    title === undefined
      ? ""
      : ` "${title.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  return `![${escapedAlt}](${src}${titleSuffix})`;
}

/**
 * `maxHeightRem` folds a height cap into the width bound: `max-height` alone
 * would not feed back through `aspect-ratio` once `width` is definite, so a
 * tall image would keep a box wider than the picture it draws.
 */
function authoredImageSizeStyle(
  width: string | number | undefined,
  height: string | number | undefined,
  maxHeightRem = 30,
): CSSProperties | undefined {
  const parsedWidth = Number(width);
  const parsedHeight = Number(height);
  const hasWidth = Number.isFinite(parsedWidth) && parsedWidth > 0;
  const hasHeight = Number.isFinite(parsedHeight) && parsedHeight > 0;
  if (hasWidth && hasHeight) {
    return {
      width: parsedWidth,
      height: "auto",
      aspectRatio: `${parsedWidth} / ${parsedHeight}`,
      maxWidth: `min(100%, 30rem, ${(maxHeightRem * parsedWidth) / parsedHeight}rem)`,
    };
  }
  if (hasWidth) return { maxWidth: `min(100%, 30rem, ${parsedWidth}px)` };
  if (hasHeight) return { maxHeight: `min(30rem, ${parsedHeight}px)` };
  return undefined;
}

const CHAT_MARKDOWN_WORKSPACE_IMAGE_CLASS_NAME = cn(
  CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME,
  CHAT_MARKDOWN_MEDIA_FRAME_CLASS_NAME,
);
const MarkdownLinkContext = React.createContext(false);

function expandableMarkdownImageProps(
  onImageExpand: ((preview: ExpandedImagePreview) => void) | undefined,
  alt: string,
) {
  if (!onImageExpand) return {};
  const previewName = alt.trim() || "image";
  const expand = (event: ReactMouseEvent | ReactKeyboardEvent) => {
    if (event.currentTarget.closest("a")) return;
    event.preventDefault();
    event.stopPropagation();
    const item = markdownImageItems.get(event.currentTarget);
    if (item) onImageExpand(markdownImageGallery(event.currentTarget, item));
  };
  return {
    role: "button" as const,
    tabIndex: 0,
    "aria-label": `Preview ${previewName}`,
    onClick: expand,
    onKeyDown: (event: ReactKeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") expand(event);
    },
  };
}

function ChatMarkdownMediaUnavailableLabel(props: {
  readonly alt: string;
  readonly kind?: "image" | "video" | undefined;
  readonly detail?: string | undefined;
}) {
  return (
    <span data-thread-find-ignore className="inline-flex items-center gap-1.5">
      <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
      {mediaUnavailableText(props.kind ?? "image", props.alt, props.detail)}
    </span>
  );
}

function ChatMarkdownImageFallback(props: {
  readonly alt: string;
  readonly copyMarkdown?: string | undefined;
  readonly kind?: "image" | "video";
  readonly actionsSource?: MediaActionSource | undefined;
  readonly detail?: string | undefined;
}) {
  const content = (
    <span
      data-markdown-copy={props.copyMarkdown}
      className={cn(
        CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME,
        "rounded-md border border-border/40 bg-muted/40 px-2 py-1 text-xs text-muted-foreground",
      )}
    >
      <ChatMarkdownMediaUnavailableLabel
        alt={props.alt}
        kind={props.kind}
        detail={props.detail}
      />
    </span>
  );
  return props.actionsSource ? (
    <MediaActions source={props.actionsSource}>{content}</MediaActions>
  ) : (
    content
  );
}

const CHAT_MARKDOWN_IMAGE_FRAME_CLASS_NAME = cn(
  "aspect-video w-full overflow-hidden bg-muted/60",
  CHAT_MARKDOWN_MEDIA_MAX_WIDTH_CLASS_NAME,
  CHAT_MARKDOWN_MEDIA_FRAME_CLASS_NAME,
);

/**
 * Callers key this on the file's identity, not its URL: a re-signed URL for
 * the same file keeps the decoded image on screen while the new bytes arrive,
 * and a different file starts from the slot again.
 */
function ChatMarkdownImage(props: {
  readonly src: string | null;
  readonly sourceFailed?: boolean | undefined;
  readonly unavailableDetail?: string | undefined;
  readonly alt: string;
  readonly copyMarkdown: string | undefined;
  readonly standalone: boolean;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
  /** Names the picture across reloads, so the size it turns out to have is there next time. */
  readonly sizeKey: string;
  readonly maxHeightRem?: number | undefined;
  readonly imageProps?:
    | Omit<ComponentProps<"img">, "src" | "alt" | "className" | "style">
    | undefined;
  readonly actionsSource: MediaActionSource;
  readonly originalUrl?: string | undefined;
  readonly onImageExpand?:
    | ((preview: ExpandedImagePreview) => void)
    | undefined;
}) {
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [seenSize, setSeenSize] = useState(() =>
    recallImageSize(props.sizeKey),
  );
  const size = seenSize;
  const maxHeightRem = props.maxHeightRem ?? 30;
  // Without a size the slot is a guess, and everything below moves when the picture arrives.
  const style =
    props.style ??
    (size
      ? authoredImageSizeStyle(size.width, size.height, maxHeightRem)
      : maxHeightRem !== 30
        ? { maxHeight: `${maxHeightRem}rem` }
        : undefined);
  const noteSize = (image: HTMLImageElement) => {
    const { naturalWidth: width, naturalHeight: height } = image;
    if (width <= 0 || height <= 0) return;
    rememberImageSize(props.sizeKey, { width, height });
    setSeenSize((seen) =>
      seen?.width === width && seen.height === height
        ? seen
        : { width, height },
    );
  };
  const src = props.src ?? loadedSrc;
  const failed =
    props.sourceFailed === true || (src !== null && failedSrc === src);
  const settled =
    src !== null && !failed && (!props.standalone || loadedSrc !== null);
  // Cached images are complete before `onLoad` can fire.
  const markLoadedIfComplete = (image: HTMLImageElement | null) => {
    if (!image) return;
    if (image.complete && image.naturalWidth > 0) {
      setLoadedSrc(image.currentSrc || image.src);
      noteSize(image);
    }
    markdownImageItems.set(image, {
      src,
      name: props.alt.trim() || "image",
      actionsSource: props.actionsSource,
      ...(props.originalUrl ? { originalUrl: props.originalUrl } : {}),
    });
  };
  const imageEvents = (loadingSrc: string) => ({
    onLoad: (event: React.SyntheticEvent<HTMLImageElement>) => {
      setLoadedSrc(loadingSrc);
      setFailedSrc(null);
      noteSize(event.currentTarget);
    },
    onError: () => {
      setFailedSrc(loadingSrc);
      setLoadedSrc(null);
    },
  });

  if (settled) {
    return (
      <MediaActions source={props.actionsSource}>
        <img
          {...props.imageProps}
          ref={markLoadedIfComplete}
          src={src}
          alt={props.alt}
          data-markdown-copy={props.copyMarkdown}
          decoding="async"
          draggable={false}
          className={cn(
            CHAT_MARKDOWN_IMAGE_SIZE_CLASS_NAME,
            props.className,
            props.onImageExpand && "cursor-zoom-in",
          )}
          style={style}
          {...expandableMarkdownImageProps(props.onImageExpand, props.alt)}
          {...imageEvents(src)}
        />
      </MediaActions>
    );
  }
  if (!props.standalone) {
    return failed ? (
      <ChatMarkdownImageFallback
        alt={props.alt}
        copyMarkdown={props.copyMarkdown}
        actionsSource={props.actionsSource}
        detail={props.unavailableDetail}
      />
    ) : (
      <span
        id={props.imageProps?.id}
        data-markdown-copy={props.copyMarkdown}
        role="status"
        aria-label="Loading image"
        className={CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME}
      />
    );
  }
  return (
    <MediaActions source={props.actionsSource}>
      <span
        id={props.imageProps?.id}
        data-markdown-copy={props.copyMarkdown}
        className={cn(
          CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME,
          CHAT_MARKDOWN_IMAGE_FRAME_CLASS_NAME,
          "relative",
        )}
        style={style}
        {...(failed
          ? { role: "alert" as const }
          : { role: "status" as const, "aria-label": "Loading image" })}
      >
        {failed ? (
          <span className="flex size-full items-center justify-center p-2 text-center text-xs text-muted-foreground">
            <ChatMarkdownMediaUnavailableLabel
              alt={props.alt}
              detail={props.unavailableDetail}
            />
          </span>
        ) : src !== null ? (
          <img
            ref={markLoadedIfComplete}
            src={src}
            alt={props.alt}
            decoding="async"
            draggable={false}
            className="invisible absolute inset-0 size-full"
            {...imageEvents(src)}
          />
        ) : null}
      </span>
    </MediaActions>
  );
}

function ChatMarkdownVideo(props: {
  readonly src: string | null;
  readonly alt: string;
  readonly copyMarkdown: string | undefined;
  readonly originalUrl?: string | undefined;
  readonly sourceFailed?: boolean | undefined;
  readonly style?: CSSProperties | undefined;
  readonly mediaIdentity?: string | undefined;
  readonly actionsSource?: MediaActionSource | undefined;
  readonly onRetry?: (() => Promise<unknown>) | undefined;
}) {
  return (
    <MediaVideoPlayer
      key={props.mediaIdentity ?? props.copyMarkdown ?? props.src}
      src={props.src}
      sourceFailed={props.sourceFailed}
      label={props.alt}
      originalUrl={props.originalUrl}
      style={props.style}
      copyMarkdown={props.copyMarkdown}
      className={cn(
        CHAT_MARKDOWN_MEDIA_LAYOUT_CLASS_NAME,
        CHAT_MARKDOWN_MEDIA_MAX_WIDTH_CLASS_NAME,
        "w-full",
      )}
      videoClassName={cn(
        CHAT_MARKDOWN_MEDIA_BOUNDS_CLASS_NAME,
        CHAT_MARKDOWN_MEDIA_FRAME_CLASS_NAME,
      )}
      onRetry={props.onRetry}
      actionsSource={props.actionsSource}
    />
  );
}

export const ChatMarkdownAssetImage = memo(
  function ChatMarkdownAssetImage(props: {
    readonly resource: Extract<
      AssetResource,
      {
        readonly _tag:
          | "attachment"
          | "workspace-file"
          | "media-file"
          | "github-media"
          | "tool-output-image";
      }
    >;
    readonly kind?: "image" | "video";
    readonly alt: string;
    readonly copyMarkdown?: string;
    readonly srcFragment?: string;
    readonly standalone?: boolean | undefined;
    readonly maxHeightRem?: number | undefined;
    readonly style?: CSSProperties | undefined;
    readonly className?: string | undefined;
    readonly imageProps?:
      | Omit<ComponentProps<"img">, "src" | "alt" | "className" | "style">
      | undefined;
    readonly originalUrl?: string | undefined;
    readonly framed?: boolean | undefined;
    readonly fallbackSrc?: string | undefined;
    readonly workspaceRoot?: string | undefined;
    readonly workspaceMutationId?: string | null | undefined;
    readonly onImageExpand?:
      | ((preview: ExpandedImagePreview) => void)
      | undefined;
  }) {
    const assetUrl = useAssetUrlState(props.resource);
    const refreshAssetUrl = useAssetUrlRefresh(props.resource);
    const connectionReady = usePreparedConnection() !== null;
    const resource = props.resource;
    const refreshToken = JSON.stringify([resource, props.workspaceMutationId]);
    const handledRefreshToken = useRef<string | null | undefined>(undefined);
    const assetLoading =
      assetUrl._tag === "Loading" || assetUrl.waiting === true;
    useEffect(() => {
      if (!connectionReady) {
        handledRefreshToken.current = null;
        return;
      }
      if (
        props.workspaceMutationId === undefined ||
        props.kind === "video" ||
        (resource._tag !== "media-file" &&
          resource._tag !== "workspace-file") ||
        handledRefreshToken.current === refreshToken
      ) {
        return;
      }
      if (assetLoading) {
        // Only the initial mount shares a pending request; edits and reconnects need a new one.
        if (handledRefreshToken.current === undefined) {
          handledRefreshToken.current = refreshToken;
        }
        return;
      }
      handledRefreshToken.current = refreshToken;
      void refreshAssetUrl().catch(() => undefined);
    }, [
      assetLoading,
      connectionReady,
      props.kind,
      props.workspaceMutationId,
      refreshAssetUrl,
      refreshToken,
      resource._tag,
    ]);
    const path =
      resource._tag === "media-file"
        ? resource.path
        : resource._tag === "workspace-file" && props.workspaceRoot
          ? `${props.workspaceRoot.replace(/[\\/]+$/, "")}/${resource.path}`
          : undefined;
    const reference = path
      ? mediaFileReference(path, props.workspaceRoot)
      : props.originalUrl
        ? mediaUrlReference(props.originalUrl)
        : undefined;
    const relativePath =
      reference?.kind === "file" ? reference.relativePath : undefined;
    const fallbackSrc =
      assetUrl._tag === "Failure" ? props.fallbackSrc : undefined;
    const src =
      assetUrl._tag === "Success"
        ? assetUrl.url + (props.srcFragment ?? "")
        : fallbackSrc === undefined
          ? null
          : fallbackSrc + (props.srcFragment ?? "");
    const mediaIdentity = JSON.stringify([props.resource, props.srcFragment]);
    const actionsSource: MediaActionSource = {
      kind: props.kind ?? "image",
      name: props.alt || (props.kind ?? "image"),
      src,
      ...(fallbackSrc === undefined ? { asset: { resource } } : {}),
      ...(reference ? { reference } : {}),
      ...(relativePath &&
      (resource._tag === "media-file" || resource._tag === "workspace-file")
        ? {
            onOpenFile: () =>
              useRightPanelStore
                .getState()
                .openFile({ threadId: resource.threadId }, relativePath),
          }
        : {}),
    };

    if (props.kind === "video") {
      return (
        <ChatMarkdownVideo
          src={src}
          sourceFailed={
            assetUrl._tag === "Failure" && fallbackSrc === undefined
          }
          alt={props.alt}
          copyMarkdown={props.copyMarkdown}
          originalUrl={props.originalUrl}
          style={props.style}
          mediaIdentity={JSON.stringify([props.resource, props.srcFragment])}
          onRetry={refreshAssetUrl}
          actionsSource={actionsSource}
        />
      );
    }

    return (
      <ChatMarkdownImage
        key={mediaIdentity}
        sizeKey={mediaIdentity}
        maxHeightRem={props.maxHeightRem}
        src={src}
        sourceFailed={assetUrl._tag === "Failure" && fallbackSrc === undefined}
        unavailableDetail={
          assetUrl._tag === "Failure" &&
          assetUrl.reason === "missing-file-access" &&
          fallbackSrc === undefined
            ? MISSING_FILE_ACCESS_MESSAGE
            : undefined
        }
        alt={props.alt}
        copyMarkdown={props.copyMarkdown}
        standalone={props.standalone ?? true}
        className={cn(
          props.framed === false
            ? undefined
            : CHAT_MARKDOWN_WORKSPACE_IMAGE_CLASS_NAME,
          props.className,
        )}
        style={props.style}
        imageProps={props.imageProps}
        actionsSource={actionsSource}
        originalUrl={props.originalUrl}
        onImageExpand={props.onImageExpand}
      />
    );
  },
);

function leadingExternalLinkTextLength(text: string): number {
  const protocol = /^(?:https?:\/\/)/i.exec(text)?.[0];
  if (protocol) return protocol.length;
  return Math.min(text.length, 1);
}

function breakableExternalLinkText(text: string): ReactNode[] {
  return Array.from(text, (character, index) => (
    <React.Fragment key={`${index}:${character}`}>
      {character}
      <wbr />
    </React.Fragment>
  ));
}

function plainHastText(node: unknown): string | null {
  if (
    !node ||
    typeof node !== "object" ||
    !("children" in node) ||
    !Array.isArray(node.children)
  ) {
    return null;
  }
  const parts = node.children.map((child) => {
    if (
      child &&
      typeof child === "object" &&
      "type" in child &&
      child.type === "text" &&
      "value" in child &&
      typeof child.value === "string"
    ) {
      return child.value;
    }
    return null;
  });
  return parts.every((part) => part !== null) ? parts.join("") : null;
}

function hastPlainTextDeep(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  if (
    "type" in node &&
    node.type === "text" &&
    "value" in node &&
    typeof node.value === "string"
  ) {
    return node.value;
  }
  if (!("children" in node) || !Array.isArray(node.children)) return "";
  return node.children.map(hastPlainTextDeep).join("");
}

function hastHasText(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  if (
    "type" in node &&
    node.type === "text" &&
    "value" in node &&
    typeof node.value === "string" &&
    node.value.trim().length > 0
  ) {
    return true;
  }
  return (
    "children" in node &&
    Array.isArray(node.children) &&
    node.children.some(hastHasText)
  );
}

const SANITIZED_FRAGMENT_PREFIX = "user-content-";

function decodeMarkdownFragmentId(href: string): string {
  const encodedId = href.slice(1);
  try {
    return decodeURIComponent(encodedId);
  } catch {
    return encodedId;
  }
}

function normalizeSanitizedFragmentId(id: string): string {
  let normalizedId = id;
  while (normalizedId.startsWith(SANITIZED_FRAGMENT_PREFIX)) {
    normalizedId = normalizedId.slice(SANITIZED_FRAGMENT_PREFIX.length);
  }
  return normalizedId;
}

function findMarkdownFragmentTarget(
  anchor: HTMLAnchorElement,
  href: string,
): HTMLElement | null {
  const decodedId = decodeMarkdownFragmentId(href);
  const normalizedId = normalizeSanitizedFragmentId(decodedId);
  const matchesFragment = (element: HTMLElement) =>
    element.id === decodedId ||
    normalizeSanitizedFragmentId(element.id) === normalizedId;
  const markdownRoot = anchor.closest<HTMLElement>(".chat-markdown");
  if (markdownRoot) {
    const localTargets = Array.from(
      markdownRoot.querySelectorAll<HTMLElement>("[id]"),
    );
    const localTarget = localTargets.find(matchesFragment);
    if (localTarget) return localTarget;
  }

  return (
    document.getElementById(decodedId) ??
    Array.from(document.querySelectorAll<HTMLElement>("[id]")).find(
      matchesFragment,
    ) ??
    null
  );
}

function handleMarkdownFragmentClick(
  event: ReactMouseEvent<HTMLAnchorElement>,
  href: string,
) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }

  // Never let the browser follow the fragment or write it to the URL: desktop keeps
  // its route in the hash, so replacing the hash navigates away from the thread.
  event.preventDefault();
  findMarkdownFragmentTarget(event.currentTarget, href)?.scrollIntoView({
    block: "start",
  });
}

type HeadingHastNode = {
  type?: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HeadingHastNode[];
};

function githubHeadingSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replace(/ /g, "-");
}

/**
 * Like the sanitizer's ids, they carry the `user-content-` prefix so they cannot clobber app
 * element ids; fragment lookup strips it.
 */
function rehypeHeadingIds() {
  return (tree: HeadingHastNode) => {
    const taken = new Set<string>();
    const collect = (node: HeadingHastNode) => {
      const id = node.properties?.id;
      if (typeof id === "string") taken.add(id);
      node.children?.forEach(collect);
    };
    collect(tree);
    const nextSuffix = new Map<string, number>();
    const visit = (node: HeadingHastNode) => {
      if (
        node.type === "element" &&
        node.tagName &&
        /^h[1-6]$/.test(node.tagName)
      ) {
        const slug = githubHeadingSlug(hastPlainTextDeep(node));
        if (node.properties?.id === undefined && slug) {
          let count = nextSuffix.get(slug) ?? 0;
          let id = `${SANITIZED_FRAGMENT_PREFIX}${slug}`;
          while (taken.has(id)) {
            count += 1;
            id = `${SANITIZED_FRAGMENT_PREFIX}${slug}-${count}`;
          }
          nextSuffix.set(slug, count);
          taken.add(id);
          node.properties = { ...node.properties, id };
        }
        return;
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

// Heading ids are added after sanitizing, which would prefix them a second time.
const CHAT_MARKDOWN_RENDER_REHYPE_PLUGINS = [
  ...CHAT_MARKDOWN_REHYPE_PLUGINS_BEFORE_RAW,
  rehypeRawWhenLoaded,
  ...CHAT_MARKDOWN_REHYPE_PLUGINS_AFTER_RAW,
  rehypeHeadingIds,
] satisfies NonNullable<ReactMarkdownOptions["rehypePlugins"]>;
// agents: the same plugins, used once the HTML parser is here: a new list is what makes the
// (compiler-memoized) markdown render again with it.
const CHAT_MARKDOWN_RENDER_REHYPE_PLUGINS_RAW_HTML_LOADED = [
  ...CHAT_MARKDOWN_RENDER_REHYPE_PLUGINS,
] satisfies NonNullable<ReactMarkdownOptions["rehypePlugins"]>;

const CHAT_MARKDOWN_LITERAL_HTML_REHYPE_PLUGINS = [
  rehypeHeadingIds,
] satisfies NonNullable<ReactMarkdownOptions["rehypePlugins"]>;

function MarkdownExternalLinkContent({
  host,
  plainText,
  children,
}: {
  host: string;
  plainText: string | null;
  children: ReactNode;
}) {
  if (plainText) {
    const leadingLength = leadingExternalLinkTextLength(plainText);
    return (
      <>
        <span className="whitespace-nowrap">
          <MarkdownLinkFavicon host={host} />
          {plainText.slice(0, leadingLength)}
        </span>
        {breakableExternalLinkText(plainText.slice(leadingLength))}
      </>
    );
  }

  const childNodes = Children.toArray(children);
  const firstChild = childNodes[0];

  if (typeof firstChild === "string" && firstChild.length > 0) {
    const leadingLength = leadingExternalLinkTextLength(firstChild);
    return (
      <>
        <span className="whitespace-nowrap">
          <MarkdownLinkFavicon host={host} />
          {firstChild.slice(0, leadingLength)}
        </span>
        {breakableExternalLinkText(firstChild.slice(leadingLength))}
        {childNodes.slice(1)}
      </>
    );
  }

  return (
    <>
      <span className="whitespace-nowrap">
        <MarkdownLinkFavicon host={host} />
        {firstChild}
      </span>
      {childNodes.slice(1)}
    </>
  );
}

const MarkdownFileLink = memo(function MarkdownFileLink({
  href,
  targetPath,
  iconPath,
  workspaceRelativePath,
  panelPath,
  line,
  label,
  copyMarkdown,
  theme,
  threadRef,
  onOpenInPanel,
  onOpenMedia,
  resolveCopyPaths,
}: MarkdownFileLinkProps) {
  const handleOpenInFilePreview = () => {
    if (threadRef && panelPath) {
      onOpenInPanel(panelPath, line);
      return;
    }
    onOpenMedia?.();
  };

  const handleCopy = (resolveValue: () => Promise<string>, title: string) => {
    if (typeof window === "undefined" || !navigator.clipboard?.writeText) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: `Failed to copy ${title.toLowerCase()}`,
          description: "Clipboard API unavailable.",
        }),
      );
      return;
    }

    const value = resolveValue().then((text) =>
      formatFilePathForClipboard(text, targetPath),
    );
    // Start the write before workspace lookup finishes so Safari retains the user gesture.
    const write =
      typeof navigator.clipboard.write === "function" &&
      typeof ClipboardItem !== "undefined"
        ? navigator.clipboard.write([
            new ClipboardItem({
              "text/plain": value.then(
                (text) => new Blob([text], { type: "text/plain" }),
              ),
            }),
          ])
        : value.then((text) => navigator.clipboard.writeText(text));
    void Promise.all([write, value]).then(
      ([, text]) => {
        toastManager.add({
          type: "success",
          title: `${title} copied`,
          description: text,
        });
      },
      (error) => {
        reportMarkdownActionFailure(
          {
            operation: "copy-file-path",
            target: targetPath,
            copyTarget: title,
          },
          error,
        );
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: `Failed to copy ${title.toLowerCase()}`,
            description:
              error instanceof Error ? error.message : "An error occurred.",
          }),
        );
      },
    );
  };

  const showFileContextMenu = async (position: { x: number; y: number }) => {
    const api = readLocalApi();
    if (!api) return;

    try {
      const copyItems = markdownFileCopyMenuItems({
        targetPath,
        workspaceRelativePath,
      });
      const clicked = await api.contextMenu.show(
        [
          ...(onOpenMedia
            ? ([{ id: "preview-media", label: "Preview media" }] as const)
            : []),
          ...copyItems.map(({ id, label }) => ({ id, label })),
        ] as const,
        position,
      );

      if (clicked === "preview-media") {
        onOpenMedia?.();
        return;
      }
      if (clicked === "copy-relative" || clicked === "copy-full") {
        handleCopy(
          () =>
            resolveCopyPaths().then((paths) =>
              clicked === "copy-relative" ? paths.relativePath : paths.fullPath,
            ),
          clicked === "copy-relative" ? "Relative path" : "Full path",
        );
      }
    } catch (cause) {
      reportMarkdownActionFailure(
        { operation: "show-file-context-menu", target: targetPath },
        cause,
      );
    }
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const position =
      event.clientX === 0 && event.clientY === 0
        ? (() => {
            const bounds = event.currentTarget.getBoundingClientRect();
            return { x: bounds.left, y: bounds.bottom };
          })()
        : { x: event.clientX, y: event.clientY };
    void showFileContextMenu(position);
  };

  const canOpenInPanel = threadRef !== undefined && Boolean(panelPath);
  const hasPrimaryAction = canOpenInPanel || onOpenMedia !== undefined;

  return (
    <LazyTooltip
      content={
        <span className="block max-w-[min(32rem,80vw)] overflow-x-auto whitespace-nowrap font-mono text-xs [scrollbar-width:thin]">
          <WorkspaceEntryTooltip path={iconPath} label={targetPath} />
        </span>
      }
    >
      {hasPrimaryAction ? (
        <ContextChip
          kind="mention"
          render={<a href={href} />}
          className={MARKDOWN_FILE_LINK_CLASS_NAME}
          data-markdown-copy={copyMarkdown}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            handleOpenInFilePreview();
          }}
          onContextMenu={handleContextMenu}
        >
          <FileTagChipContent path={iconPath} label={label} theme={theme} />
        </ContextChip>
      ) : (
        <ContextChip
          kind="mention"
          render={<button type="button" />}
          aria-label={`File options for ${label}`}
          aria-haspopup="menu"
          className={cn(MARKDOWN_FILE_LINK_CLASS_NAME, "select-text")}
          data-markdown-copy={copyMarkdown}
          onClick={handleContextMenu}
          onContextMenu={handleContextMenu}
        >
          <FileTagChipContent path={iconPath} label={label} theme={theme} />
        </ContextChip>
      )}
    </LazyTooltip>
  );
}, areMarkdownFileLinkPropsEqual);

function areMarkdownFileLinkPropsEqual(
  previous: Readonly<MarkdownFileLinkProps>,
  next: Readonly<MarkdownFileLinkProps>,
): boolean {
  return (
    previous.href === next.href &&
    previous.targetPath === next.targetPath &&
    previous.iconPath === next.iconPath &&
    previous.workspaceRelativePath === next.workspaceRelativePath &&
    previous.panelPath === next.panelPath &&
    previous.line === next.line &&
    previous.label === next.label &&
    previous.copyMarkdown === next.copyMarkdown &&
    previous.theme === next.theme &&
    previous.threadRef === next.threadRef &&
    previous.onOpenInPanel === next.onOpenInPanel &&
    previous.onOpenMedia === next.onOpenMedia &&
    previous.resolveCopyPaths === next.resolveCopyPaths
  );
}

function useChatMarkdownState({
  text,
  inline = false,
  cwd,
  threadRef,
  serverContext: explicitServerContext = false,
  pullRequestPanelRef,
  onTaskListChange,
  isStreaming = false,
  skills = EMPTY_MARKDOWN_SKILLS,
  onUseArtifactTemplate,
  onRunShellCommand,
  imageBaseDir,
  workspaceMutationId,
  onImageExpand,
  renderContextReference,
  headingLevelOffset = 0,
  githubMedia = false,
}: ChatMarkdownProps) {
  const resolvedTheme = useRenderedAppearance();
  const markdownRef = useRef<HTMLElement>(null);
  const mediaRequestId = useRef(0);
  // A preview opened from another thread or workspace never carries over.
  const mediaScopeKey = [threadRef?.threadId, cwd, imageBaseDir].join("\u0000");
  // Tagged with the scope it was opened in: a request from the previous scope can
  // resolve before the effect cleanup below invalidates it, and must stay hidden.
  const [localMedia, setLocalMedia] = useState<{
    scope: string;
    preview: ExpandedImagePreview;
  } | null>(null);
  const localMediaPreview =
    localMedia?.scope === mediaScopeKey ? localMedia.preview : null;
  const closeLocalMediaPreview = () => setLocalMedia(null);
  const expandMedia =
    onImageExpand ??
    ((preview: ExpandedImagePreview) =>
      setLocalMedia({ scope: mediaScopeKey, preview }));
  const [mediaScope, setMediaScope] = useState(mediaScopeKey);
  if (mediaScope !== mediaScopeKey) {
    setMediaScope(mediaScopeKey);
    setLocalMedia(null);
  }
  // A layout cleanup runs in the commit that changes scope, so a request resolving
  // before paint cannot reach a parent onImageExpand either.
  useLayoutEffect(
    () => () => {
      mediaRequestId.current += 1;
    },
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Leaving the scope invalidates media requests still loading for it.
    [mediaScopeKey],
  );
  const createAssetUrl = useAtomQueryRunner(pageLink, {
    reportFailure: false,
    refresh: true,
  });
  const searchProjectEntries = useAtomQueryRunner(
    projectEnvironment.searchEntries,
    {
      reportFailure: false,
    },
  );
  const pullRequestLinking = usePullRequestLinking();
  // Markdown in a thread can reach the server for its files, links and media.
  const serverContext = threadRef != null || explicitServerContext;
  const canOperateHost =
    useEnvironmentScope(AuthOrchestrationOperateScope) && serverContext;
  const canOperatePreview =
    useEnvironmentScope(AuthPreviewOperateScope) && serverContext;
  const openMarkdownMedia = (
    source: string,
    resolvedFilePath?: string,
    clickedImage?: HTMLImageElement | null,
  ) => {
    const requestId = ++mediaRequestId.current;
    void resolveMarkdownMediaPreview({
      source,
      resolvedFilePath,
      cwd,
      threadRef,
      // Read at click time: a reconnect replaces the prepared connection, and
      // subscribing would hand every rendered markdown element a new context.
      httpBaseUrl: !serverContext
        ? undefined
        : readPreparedConnection()?.httpBaseUrl,
      createAssetUrl,
      onOpenFile: threadRef
        ? (path) => useRightPanelStore.getState().openFile(threadRef, path)
        : undefined,
    }).then(
      (preview) => {
        if (preview && mediaRequestId.current === requestId) {
          const selected = preview.images[preview.index];
          expandMedia(
            selected && selected.type !== "video" && markdownRef.current
              ? markdownImageGallery(
                  clickedImage ?? markdownRef.current,
                  selected,
                )
              : preview,
          );
        }
      },
      (error: unknown) => {
        if (mediaRequestId.current !== requestId) return;
        const description =
          error instanceof Error
            ? error.message
            : "The file could not be loaded. It may have been moved or deleted.";
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Media unavailable",
            description,
          }),
        );
      },
    );
  };
  const diffThemeName = resolveDiffThemeName(resolvedTheme);
  const markdownFileLinkMetaByHref = (() => {
    const metaByHref = new Map<
      string,
      NonNullable<ReturnType<typeof resolveMarkdownFileLinkMeta>>
    >();
    for (const href of extractMarkdownLinkHrefs(
      renderCodexInlineDirectivesAsMarkdown(text),
    )) {
      if (parseComposerContextHref(href)) continue;
      const normalizedHref = normalizeMarkdownLinkHrefKey(href);
      if (metaByHref.has(normalizedHref)) continue;
      const meta = resolveMarkdownFileLinkMeta(
        normalizedHref,
        cwd,
        imageBaseDir ?? cwd,
      );
      if (meta) {
        metaByHref.set(normalizedHref, meta);
      }
    }
    return metaByHref;
  })();
  const inlineCodeFileLinkMetaByText = (() => {
    const metaByText = new Map<string, MarkdownFileLinkMeta>();
    for (const span of extractInlineCodeSpans(text)) {
      if (metaByText.has(span)) continue;
      const meta = resolveInlineCodeFileLinkMeta(
        span,
        cwd,
        imageBaseDir ?? cwd,
      );
      if (meta) {
        metaByText.set(span, meta);
      }
    }
    return metaByText;
  })();
  const fileLinkParentSuffixByPath = (() => {
    const filePaths = [
      ...[...markdownFileLinkMetaByHref.values()].map((meta) => meta.filePath),
      ...[...inlineCodeFileLinkMetaByText.values()].map(
        (meta) => meta.filePath,
      ),
    ];
    return buildFileLinkParentSuffixByPath(filePaths);
  })();
  const markdownUrlTransform = (href: string) => {
    if (parseAssistantCitationHref(href)) return href;
    if (parseComposerContextHref(href)) return href;
    if (parseThreadLinkHref(href)) return href;
    if (isWindowsDrivePathHref(href)) return href;
    return rewriteMarkdownFileUriHref(href) ?? defaultUrlTransform(href);
  };
  const handleCopy = (event: ReactClipboardEvent<HTMLElement>) => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !event.clipboardData) return;
    const payload = chatMarkdownClipboardPayload(selection);
    if (!payload) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", payload.text);
    const fragment = event.clipboardData.getData(
      COMPOSER_CONTEXT_CLIPBOARD_MIME,
    );
    event.clipboardData.setData(
      "text/html",
      fragment
        ? encodeComposerContextClipboardHtml(
            payload.text,
            fragment,
            payload.html,
          )
        : payload.html,
    );
  };
  const openDeferredMarkdownLink = useOpenLink(threadRef);
  // Subscribed rather than read at click time: the anchor has to decide
  // synchronously whether to intercept its `_blank`, and a subscription is what
  // makes a persisted "app" apply once settings hydrate after launch.
  const linkTargetPreference = useClientSettings(
    (settings) => settings.browserLinkTarget,
  );
  const mathEnabled = useClientSettings(
    (settings) => settings.mathRenderingEnabled,
  );
  const resolveThreadPullRequest = (
    href: string,
  ): (PullRequestKey & { readonly url: string }) | null => {
    if (
      threadRef === undefined ||
      readThreadShell(threadRef) === null ||
      !pullRequestLinking.canLink(href)
    )
      return null;
    const parsed = parseChangeRequestUrl(href);
    return parsed === null ? null : { ...parsed, url: href };
  };
  const linkedThreadPullRequestFor = (href: string) => {
    if (
      threadRef === undefined ||
      !pullRequestLinking.isLinked(readThreadShell(threadRef), href)
    )
      return null;
    const parsed = parseChangeRequestUrl(href);
    return parsed === null ? null : { ...parsed, url: href };
  };
  const updateThreadPullRequestLink = async (href: string, linked: boolean) => {
    if (
      threadRef === undefined ||
      (!linked && linkedThreadPullRequestFor(href) === null)
    )
      return;
    if (!readEnvironmentScope(AuthOrchestrationOperateScope)) return;
    await pullRequestLinking.changeLink(threadRef, href, linked);
  };

  const findWorkspaceFileMatch = async (fileLinkMeta: MarkdownFileLinkMeta) => {
    const workspaceRelativePath = fileLinkMeta.workspaceLookupPath;
    if (
      !workspaceRelativePath ||
      !cwd ||
      !serverContext ||
      !readEnvironmentScope(AuthFilesystemReadScope)
    ) {
      return null;
    }
    const isBasename = needsWorkspaceBasenameLookup(workspaceRelativePath);
    const strippedPath = isBasename
      ? null
      : stripRepeatedWorkspacePrefix(workspaceRelativePath, cwd);
    if (!isBasename && strippedPath === null) return null;
    const result = await searchProjectEntries({
      cwd,
      query: strippedPath ?? workspaceRelativePath,
      limit: WORKSPACE_BASENAME_LOOKUP_LIMIT,
      kind: "file",
    });
    if (result._tag !== "Success") return null;
    if (strippedPath === null) {
      return pickWorkspaceBasenameMatch(
        workspaceRelativePath,
        result.value.entries,
      );
    }
    // Search can be truncated or still scanning, so it cannot rule out the literal path, and
    // the server has no way to say whether that path exists: keep the path as written.
    return null;
  };
  const openFileInPanel = (
    fileLinkMeta: MarkdownFileLinkMeta,
    panelPath: string,
  ) => {
    if (!threadRef) return;
    // Claimed on every open so a synchronous one supersedes a lookup already
    // in flight.
    const isLatestLookup = claimWorkspaceBasenameLookup();
    const openAt = (path: string) =>
      useRightPanelStore
        .getState()
        .openFile(threadRef, path, fileLinkMeta.line);
    if (
      fileLinkMeta.workspaceLookupPath === null ||
      !cwd ||
      (!needsWorkspaceBasenameLookup(panelPath) &&
        stripRepeatedWorkspacePrefix(panelPath, cwd) === null)
    ) {
      openAt(panelPath);
      return;
    }
    void (async () => {
      const match = await findWorkspaceFileMatch(fileLinkMeta);
      if (!isLatestLookup()) return;
      openAt(match ?? panelPath);
    })();
  };
  const fileLinkChip = (
    fileLinkMeta: MarkdownFileLinkMeta,
    copyMarkdown: string,
    mediaSource?: string,
  ) => {
    const resolveHostPath = () =>
      resolveMarkdownFileHostPath({
        meta: fileLinkMeta,
        cwd,
        findWorkspaceMatch: () => findWorkspaceFileMatch(fileLinkMeta),
      });
    const mediaPath = mediaSource ?? fileLinkMeta.filePath;
    const canPreviewMedia =
      mediaMimeTypeFromExtension(
        fileLinkMeta.basename.slice(fileLinkMeta.basename.lastIndexOf(".")),
      ) !== null;
    const panelPath =
      fileLinkMeta.workspaceRelativePath ??
      (!canPreviewMedia && isHostPath(fileLinkMeta.filePath)
        ? fileLinkMeta.filePath
        : null);

    return (
      <MarkdownFileLink
        href={fileLinkMeta.targetPath}
        targetPath={fileLinkMeta.targetPath}
        iconPath={fileLinkMeta.filePath}
        workspaceRelativePath={fileLinkMeta.workspaceRelativePath}
        panelPath={panelPath}
        line={fileLinkMeta.line}
        label={fileLinkLabel(
          {
            path: fileLinkMeta.filePath,
            ...(fileLinkMeta.line !== undefined
              ? { line: fileLinkMeta.line }
              : {}),
            ...(fileLinkMeta.column !== undefined
              ? { column: fileLinkMeta.column }
              : {}),
          },
          fileLinkParentSuffixByPath,
        )}
        copyMarkdown={copyMarkdown}
        theme={resolvedTheme}
        threadRef={threadRef}
        resolveCopyPaths={async () =>
          markdownFileCopyPaths(fileLinkMeta, await resolveHostPath(), cwd)
        }
        onOpenInPanel={(path) => openFileInPanel(fileLinkMeta, path)}
        onOpenMedia={
          threadRef && canPreviewMedia
            ? () => openMarkdownMedia(mediaPath, fileLinkMeta.filePath)
            : undefined
        }
      />
    );
  };

  const componentState = {
    canOperateHost,
    canOperatePreview,
    cwd,
    diffThemeName,
    serverContext,
    expandMedia,
    fileLinkChip,
    githubMedia,
    renderContextReference,
    headingLevelOffset,
    imageBaseDir,
    workspaceMutationId,
    inlineCodeFileLinkMetaByText,
    inline,
    mathEnabled,
    isStreaming,
    linkTargetPreference,
    markdownFileLinkMetaByHref,
    onTaskListChange,
    onUseArtifactTemplate,
    onRunShellCommand,
    openDeferredMarkdownLink,
    openMarkdownMedia,
    linkedThreadPullRequestFor,
    resolveThreadPullRequest,
    resolvedTheme,
    skills,
    threadRef,
    updateThreadPullRequestLink,
  };
  return {
    componentState,
    handleCopy,
    markdownRef,
    markdownUrlTransform,
    localMediaPreview,
    closeLocalMediaPreview,
  };
}

const ChatMarkdownRendererContext = React.createContext<
  ReturnType<typeof useChatMarkdownState>["componentState"]
>(null!);

// The markdown source changes on every streamed delta. Only the renderers that
// slice it by node offset read it, so it sits apart from the renderer context.
const ChatMarkdownTextContext = React.createContext("");

function markdownHeadingRenderer(level: 1 | 2 | 3 | 4 | 5 | 6) {
  const Tag = `h${level}` as const;
  return function MarkdownHeading({
    node: _node,
    ...props
  }: ComponentProps<typeof Tag> & ReactMarkdownExtraProps) {
    const { headingLevelOffset } = use(ChatMarkdownRendererContext);
    return (
      <Tag
        {...props}
        aria-level={
          headingLevelOffset > 0
            ? Math.min(level + headingLevelOffset, 6)
            : undefined
        }
      />
    );
  };
}

// Keep component types stable when streaming changes the message state.
const CHAT_MARKDOWN_COMPONENTS = {
  h1: markdownHeadingRenderer(1),
  h2: markdownHeadingRenderer(2),
  h3: markdownHeadingRenderer(3),
  h4: markdownHeadingRenderer(4),
  h5: markdownHeadingRenderer(5),
  h6: markdownHeadingRenderer(6),
  div: function MarkdownDiv({ node, children, ...props }) {
    const { onUseArtifactTemplate } = use(ChatMarkdownRendererContext);
    const artifactTemplate = artifactTemplateFromHastProperties(
      node?.properties,
    );
    if (artifactTemplate) {
      return (
        <CodexArtifactTemplateCard
          template={artifactTemplate}
          onUse={onUseArtifactTemplate}
        />
      );
    }
    return <div {...props}>{children}</div>;
  },
  p: function MarkdownParagraph({ node: _node, children, ...props }) {
    const { skills } = use(ChatMarkdownRendererContext);
    return (
      <p {...props}>{renderSkillInlineMarkdownChildren(children, skills)}</p>
    );
  },
  blockquote: function MarkdownBlockquote({ node: _node, children, ...props }) {
    const alert =
      GITHUB_ALERT_PRESENTATIONS[
        String((props as Record<string, unknown>)["data-alert"] ?? "")
      ];
    if (!alert) {
      return <blockquote {...props}>{children}</blockquote>;
    }
    return (
      <div
        role="note"
        className={cn("my-1 border-l-2 pl-3", alert.borderClassName)}
      >
        <p
          data-thread-find-ignore="true"
          className={cn(
            "flex items-center gap-1.5 font-medium",
            alert.titleClassName,
          )}
        >
          <alert.Icon aria-hidden className="size-3.5 shrink-0" />
          {alert.label}
        </p>
        {children}
      </div>
    );
  },
  ol: function MarkdownOrderedList({ node, start, style, ...props }) {
    const itemCount =
      node?.children?.filter(
        (child) => child.type === "element" && child.tagName === "li",
      ).length ?? 0;
    const gutterStyle = orderedListGutterStyle(itemCount, start);
    return (
      <ol
        {...props}
        start={start}
        style={gutterStyle ? { ...style, ...gutterStyle } : style}
      />
    );
  },
  li: function MarkdownListItem({ node, children, ...props }) {
    const { skills } = use(ChatMarkdownRendererContext);
    // The checkbox finds its marker from this offset when toggled, so list items
    // don't read the source text and re-render on every streamed token.
    // remark-gfm marks task items with this class; plain items carry no offset.
    const isTaskItem = String(props.className ?? "").includes("task-list-item");
    return (
      <li
        {...props}
        data-list-item-offset={
          isTaskItem ? node?.position?.start.offset : undefined
        }
      >
        {renderSkillInlineMarkdownChildren(children, skills)}
      </li>
    );
  },
  input: function MarkdownInput({
    node: _node,
    type,
    checked,
    disabled: _disabled,
    ...props
  }) {
    const { onTaskListChange } = use(ChatMarkdownRendererContext);
    const text = use(ChatMarkdownTextContext);
    if (type !== "checkbox" || !onTaskListChange) {
      return (
        <input
          {...props}
          type={type}
          checked={checked}
          disabled={_disabled}
          readOnly={type === "checkbox"}
        />
      );
    }
    return (
      <input
        {...props}
        type="checkbox"
        name="markdown-task"
        aria-label="Toggle task"
        checked={checked}
        onChange={(event) => {
          const listItemStart = Number(
            event.currentTarget.closest("li")?.dataset.listItemOffset,
          );
          if (!Number.isSafeInteger(listItemStart)) return;
          const markerOffset = findTaskListMarkerOffset(text, listItemStart);
          if (markerOffset === null) return;
          onTaskListChange({
            markerOffset,
            checked: event.currentTarget.checked,
          });
        }}
      />
    );
  },
  a: function MarkdownAnchor({
    node,
    href,
    children,
    title: _title,
    ...props
  }) {
    const {
      canOperateHost,
      cwd,
      serverContext,
      imageBaseDir,
      markdownFileLinkMetaByHref,
      openMarkdownMedia,
      linkedThreadPullRequestFor,
      resolveThreadPullRequest,
      updateThreadPullRequestLink,
      fileLinkChip,
      renderContextReference,
    } = use(ChatMarkdownRendererContext);
    const text = use(ChatMarkdownTextContext);
    const citation = href ? parseAssistantCitationHref(href) : null;
    if (citation) return <AssistantCitationChip citation={citation} />;
    const linkedThreadId = href ? parseThreadLinkHref(href) : null;
    if (linkedThreadId) {
      const label = hastPlainTextDeep(node) || linkedThreadId;
      return serverContext ? (
        <MarkdownThreadLink threadId={linkedThreadId} label={label} />
      ) : (
        <span>{label}</span>
      );
    }
    const contextReference = href ? parseComposerContextHref(href) : null;
    if (contextReference) {
      const label = hastPlainTextDeep(node) || contextReference.contextId;
      return renderContextReference ? (
        renderContextReference({ ...contextReference, label })
      ) : (
        <span>{label}</span>
      );
    }
    const normalizedHref = href ? normalizeMarkdownLinkHrefKey(href) : "";
    const fileLinkMeta = normalizedHref
      ? (markdownFileLinkMetaByHref.get(normalizedHref) ??
        resolveMarkdownFileLinkMeta(normalizedHref, cwd, imageBaseDir ?? cwd))
      : null;
    if (!fileLinkMeta) {
      const faviconHost = resolveExternalWebLinkHost(href);
      const hasText = hastHasText(node);
      const pullRequestAutolink = String(
        (props as Record<string, unknown>)["data-pull-request-autolink"] ?? "",
      );
      const pullRequestCopy =
        pullRequestAutolink === "commit"
          ? /\/commit\/([0-9a-f]{40})$/iu.exec(href ?? "")?.[1]
          : pullRequestAutolink === "reference"
            ? plainHastText(node)
            : undefined;
      const isPullRequestAutolink = pullRequestCopy !== undefined;
      const isSameDocumentLink = href?.startsWith("#") ?? false;
      const onClick = props.onClick;
      const linkChildren = (
        <MarkdownLinkContext value>{children}</MarkdownLinkContext>
      );
      const link = (
        <a
          {...props}
          className={cn(
            props.className,
            pullRequestAutolink === "commit" && "font-mono",
          )}
          data-markdown-copy={pullRequestCopy}
          data-markdown-image-link={!hasText || undefined}
          href={href}
          target={isSameDocumentLink ? undefined : "_blank"}
          rel={isSameDocumentLink ? undefined : "noopener noreferrer"}
          onClick={(event) => {
            onClick?.(event);
            if (isSameDocumentLink && href) {
              handleMarkdownFragmentClick(event, href);
              return;
            }
            if (
              href &&
              faviconHost !== null &&
              mediaKindFromPath(href) !== null &&
              !event.defaultPrevented &&
              !event.metaKey &&
              !event.ctrlKey &&
              !event.shiftKey &&
              !event.altKey
            ) {
              event.preventDefault();
              event.stopPropagation();
              openMarkdownMedia(
                href,
                undefined,
                event.target instanceof HTMLImageElement
                  ? event.target
                  : event.currentTarget.querySelector("img"),
              );
              return;
            }
            // agents: other links open in the system's browser, the anchor's own `_blank`.
          }}
          onContextMenu={(event) => {
            if (!href || !faviconHost) return;
            event.preventDefault();
            event.stopPropagation();
            const api = readLocalApi();
            if (!api) return;
            const threadLinkAction = !canOperateHost
              ? undefined
              : linkedThreadPullRequestFor(href) !== null
                ? "unlink-from-thread"
                : resolveThreadPullRequest(href) === null
                  ? undefined
                  : "link-to-thread";
            void showExternalLinkContextMenu({
              href,
              threadLinkAction,
              position: { x: event.clientX, y: event.clientY },
              showContextMenu: (items, position) =>
                api.contextMenu.show(items, position),
              openExternal: (target) => api.shell.openExternal(target),
              copyLink: (target) => writeTextToClipboard(target, "link"),
              updateThreadLink: updateThreadPullRequestLink,
              reportFailure: (operation, cause) => {
                reportMarkdownActionFailure({ operation, target: href }, cause);
                if (
                  operation === "link-pull-request-to-thread" ||
                  operation === "unlink-pull-request-from-thread"
                ) {
                  toastManager.add(
                    stackedThreadToast({
                      type: "error",
                      title:
                        operation === "link-pull-request-to-thread"
                          ? "Unable to link pull request"
                          : "Unable to unlink pull request",
                      description:
                        cause instanceof Error
                          ? cause.message
                          : "The request failed.",
                    }),
                  );
                }
              },
            });
          }}
        >
          {faviconHost && hasText && !isPullRequestAutolink ? (
            <MarkdownExternalLinkContent
              host={faviconHost}
              plainText={plainHastText(node)}
            >
              {linkChildren}
            </MarkdownExternalLinkContent>
          ) : (
            linkChildren
          )}
        </a>
      );
      if (!faviconHost || !href) {
        return link;
      }
      return (
        <LazyTooltip content={<span className="break-all">{href}</span>}>
          {link}
        </LazyTooltip>
      );
    }

    const label = nodeToPlainText(children);
    const start = node?.position?.start.offset;
    const end = node?.position?.end.offset;
    const source =
      start !== undefined && end !== undefined ? text.slice(start, end) : "";
    const copyMarkdown =
      source.startsWith("[") && source.includes("](")
        ? source
        : `[${(label || fileLinkMeta.basename).replace(/[\\[\]]/g, "\\$&")}](${normalizedHref})`;
    const chip = fileLinkChip(fileLinkMeta, copyMarkdown, normalizedHref);
    return isMarkdownFileLinkLabel(label, normalizedHref) ? (
      chip
    ) : (
      <span data-markdown-copy={copyMarkdown}>
        {children} {chip}
      </span>
    );
  },
  code: function MarkdownCode({ node, children, className, ...props }) {
    const {
      cwd,
      imageBaseDir,
      inlineCodeFileLinkMetaByText,
      fileLinkChip,
      mathEnabled,
      inline,
    } = use(ChatMarkdownRendererContext);
    const math = mathEnabled ? mathKind(className) : null;
    if (math) {
      return (
        <MarkdownMath
          tex={nodeToPlainText(children)}
          display={math === "display"}
          focusable={!inline}
        />
      );
    }
    if (node?.properties?.dataInlineCode != null) {
      const codeText = nodeToPlainText(children);
      const fileLinkMeta =
        inlineCodeFileLinkMetaByText.get(codeText.trim()) ??
        resolveInlineCodeFileLinkMeta(codeText, cwd, imageBaseDir ?? cwd);
      if (fileLinkMeta) {
        return fileLinkChip(
          fileLinkMeta,
          `\`${codeText}\``,
          inlineCodeFilePathCandidate(codeText) ?? codeText.trim(),
        );
      }
    }
    return (
      <code {...props} className={className}>
        {children}
      </code>
    );
  },
  img: function MarkdownImage({ node, title, src, alt, ...props }) {
    const {
      expandMedia,
      cwd,
      serverContext,
      githubMedia,
      imageBaseDir,
      threadRef,
      workspaceMutationId,
      renderContextReference,
    } = use(ChatMarkdownRendererContext);
    const imageExpand = use(MarkdownLinkContext) ? undefined : expandMedia;
    const contextReference =
      typeof src === "string" ? parseComposerContextHref(src) : null;
    if (contextReference) {
      const label = alt || contextReference.contextId;
      return renderContextReference ? (
        renderContextReference({ ...contextReference, label })
      ) : (
        <span>{label}</span>
      );
    }
    const localSrc = node?.properties?.dataLocalSrc;
    const markdownTitle = node?.properties?.dataMarkdownTitle;
    const standalone = node?.properties?.dataStandalone === true;
    const authoredSrc = typeof localSrc === "string" ? localSrc : src;
    const authoredTitle =
      typeof markdownTitle === "string" ? markdownTitle : title;
    const srcString =
      typeof authoredSrc === "string"
        ? normalizeMarkdownLinkDestination(authoredSrc)
        : "";
    const classifiedSrc =
      typeof localSrc === "string"
        ? srcString.replaceAll("\\", "/")
        : srcString;
    const altText = alt ?? "";
    const copyMarkdown = markdownImageCopy(altText, srcString, authoredTitle);
    const { className, style: _style, width, height, ...imageProps } = props;
    const authoredSizeStyle = authoredImageSizeStyle(width, height);
    const imageSource = classifyMarkdownImageSource(
      classifiedSrc,
      imageBaseDir ?? cwd,
    );
    const kind = mediaKindFromPath(classifiedSrc) ?? "image";
    const directUri = imageSource._tag === "Direct" ? imageSource.uri : null;
    const githubMediaUrl =
      directUri === null
        ? null
        : githubMediaFetchUrl(resolveProtocolRelativeMediaUrl(directUri));
    if (
      githubMedia &&
      cwd !== undefined &&
      serverContext &&
      directUri !== null &&
      githubMediaUrl !== null
    ) {
      return (
        <ChatMarkdownAssetImage
          resource={{ _tag: "github-media", cwd, url: githubMediaUrl }}
          alt={altText}
          kind={kind}
          copyMarkdown={copyMarkdown}
          standalone={standalone}
          className={className}
          style={authoredSizeStyle}
          imageProps={imageProps}
          srcFragment={markdownImageSourceFragment(classifiedSrc)}
          originalUrl={resolveProtocolRelativeMediaUrl(directUri)}
          framed={false}
          fallbackSrc={githubMediaUrl}
          onImageExpand={imageExpand}
        />
      );
    }
    if (imageSource._tag === "Direct") {
      const mediaSrc = resolveProtocolRelativeMediaUrl(imageSource.uri);
      const originalUrl =
        resolveExternalWebLinkHost(imageSource.uri) !== null
          ? imageSource.uri
          : undefined;
      const reference = mediaUrlReference(imageSource.uri);
      const actionsSource: MediaActionSource = {
        kind,
        name: altText || kind,
        src: mediaSrc,
        ...(reference ? { reference } : {}),
      };
      if (kind === "video") {
        return (
          <ChatMarkdownVideo
            src={mediaSrc}
            alt={altText}
            copyMarkdown={copyMarkdown}
            originalUrl={originalUrl}
            style={authoredSizeStyle}
            actionsSource={actionsSource}
          />
        );
      }
      return (
        <ChatMarkdownImage
          key={mediaSrc}
          sizeKey={mediaSrc}
          src={mediaSrc}
          alt={altText}
          copyMarkdown={copyMarkdown}
          standalone={standalone}
          className={className}
          style={authoredSizeStyle}
          imageProps={imageProps}
          actionsSource={actionsSource}
          originalUrl={originalUrl}
          onImageExpand={imageExpand}
        />
      );
    }
    if (imageSource._tag === "WorkspaceFile" && threadRef) {
      return (
        <ChatMarkdownAssetImage
          resource={{
            _tag: "media-file",
            threadId: threadRef.threadId,
            path: imageSource.path,
          }}
          alt={altText}
          kind={kind}
          copyMarkdown={copyMarkdown}
          srcFragment={markdownImageSourceFragment(classifiedSrc)}
          standalone={standalone}
          style={authoredSizeStyle}
          workspaceRoot={cwd}
          workspaceMutationId={workspaceMutationId}
          onImageExpand={imageExpand}
        />
      );
    }
    return (
      <ChatMarkdownImageFallback
        alt={altText}
        copyMarkdown={copyMarkdown}
        kind={kind}
      />
    );
  },
  table: function MarkdownTableRenderer({ node, ...props }) {
    const { isStreaming } = use(ChatMarkdownRendererContext);
    // Only a streaming message's tables read its source, so finished ones skip each delta.
    const text = isStreaming ? use(ChatMarkdownTextContext) : "";
    const start = node?.position?.start.offset;
    const end = node?.position?.end.offset;
    const streamedSource = !isStreaming
      ? undefined
      : start !== undefined && end !== undefined
        ? text.slice(start, end)
        : text;
    return <MarkdownTable {...props} streamedSource={streamedSource} />;
  },
  details: function MarkdownDetailsRenderer({
    node: _node,
    children,
    open: detailsOpen,
  }) {
    return <MarkdownDetails open={detailsOpen}>{children}</MarkdownDetails>;
  },
  pre: function MarkdownPre({ node, children, ...props }) {
    const {
      resolvedTheme,
      diffThemeName,
      expandMedia,
      isStreaming,
      onRunShellCommand,
      inline,
      mathEnabled,
    } = use(ChatMarkdownRendererContext);
    const text = use(ChatMarkdownTextContext);
    const codeBlock = extractCodeBlock(children);
    if (!codeBlock) {
      return <pre {...props}>{children}</pre>;
    }

    const language = extractFenceLanguage(codeBlock.className);
    if (
      mathEnabled &&
      language === "math" &&
      (!isStreaming ||
        mathKind(codeBlock.className) === "display" ||
        isClosedCodeFence(node, text, codeBlock.code))
    ) {
      return <MarkdownMath tex={codeBlock.code} display focusable={!inline} />;
    }
    const fenceTitle = extractFenceTitle(extractPreCodeMeta(node));
    const highlightedCode = (
      <RenderErrorBoundary
        resetKeys={[codeBlock.code, language, diffThemeName, isStreaming]}
        fallback={<pre {...props}>{children}</pre>}
      >
        <Suspense
          fallback={
            <pre {...props} className="invisible" aria-hidden>
              {children}
            </pre>
          }
        >
          <SuspenseShikiCodeBlock
            className={codeBlock.className}
            code={codeBlock.code}
            themeName={diffThemeName}
            isStreaming={isStreaming}
          />
        </Suspense>
      </RenderErrorBoundary>
    );
    if (language === "mermaid") {
      return (
        <MarkdownMermaidCodeBlock
          code={codeBlock.code}
          fenceTitle={fenceTitle}
          theme={resolvedTheme}
          isStreaming={
            isStreaming && !isClosedCodeFence(node, text, codeBlock.code)
          }
          onExpand={(src) =>
            expandMedia({
              images: [{ src, name: "Mermaid diagram" }],
              index: 0,
            })
          }
        >
          {highlightedCode}
        </MarkdownMermaidCodeBlock>
      );
    }
    return (
      <MarkdownCodeBlock
        code={codeBlock.code}
        language={language}
        fenceTitle={fenceTitle}
        theme={resolvedTheme}
        onRunShellCommand={
          onRunShellCommand &&
          !isStreaming &&
          isClosedCodeFence(node, text, codeBlock.code)
            ? onRunShellCommand
            : undefined
        }
        isStreaming={isStreaming}
      >
        {highlightedCode}
      </MarkdownCodeBlock>
    );
  },
} satisfies Components;

function ChatMarkdown({
  text,
  className,
  inline = false,
  lineBreaks = false,
  parseRawHtml = true,
  extraRemarkPlugins = EMPTY_REMARK_PLUGINS,
  ...props
}: ChatMarkdownProps) {
  const {
    componentState,
    handleCopy,
    markdownRef,
    markdownUrlTransform,
    localMediaPreview,
    closeLocalMediaPreview,
  } = useChatMarkdownState({ text, inline, ...props });
  // agents: a message that may hold raw HTML loads the HTML parser (rehypeRawWhenLoaded, which
  // starts the load as soon as it meets raw HTML) and renders again once it is here.
  const rawHtmlPossible = parseRawHtml && mayHaveRawHtml(text);
  const [rawHtmlLoaded, setRawHtmlLoaded] = useState(rawHtmlSupportLoaded);
  useEffect(() => {
    if (!rawHtmlPossible || rawHtmlLoaded) return;
    let live = true;
    loadRawHtmlSupport().then(
      () => {
        if (live) setRawHtmlLoaded(true);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [rawHtmlPossible, rawHtmlLoaded]);
  const incrementalParsing =
    props.isStreaming === true &&
    extraRemarkPlugins.length === 0 &&
    /(?:^|\n) {0,3}(?:`{3}|~{3})/.test(text);
  const Root = inline ? "span" : "div";
  const bindMarkdownRef = (node: HTMLElement | null) => {
    markdownRef.current = node;
  };
  const remarkPlugins = [
    ...(lineBreaks
      ? CHAT_MARKDOWN_REMARK_PLUGINS_WITH_BREAKS
      : CHAT_MARKDOWN_REMARK_PLUGINS),
    ...extraRemarkPlugins,
    ...(incrementalParsing ? [createIncrementalMarkdownPlugin()] : []),
  ];
  if (componentState.mathEnabled)
    remarkPlugins.unshift([remarkMath, { singleDollarTextMath: true }]);

  return (
    <Root
      ref={bindMarkdownRef}
      className={cn(
        "chat-markdown w-full min-w-0 [overflow-wrap:anywhere] [word-break:break-word]",
        !inline && "text-sm leading-relaxed text-foreground",
        className,
      )}
      data-streaming={componentState.isStreaming ? "" : undefined}
      onCopy={handleCopy}
    >
      <ChatMarkdownRendererContext value={componentState}>
        <ChatMarkdownTextContext value={text}>
          <ReactMarkdown
            remarkPlugins={remarkPlugins}
            rehypePlugins={
              !parseRawHtml
                ? CHAT_MARKDOWN_LITERAL_HTML_REHYPE_PLUGINS
                : rawHtmlLoaded
                  ? CHAT_MARKDOWN_RENDER_REHYPE_PLUGINS_RAW_HTML_LOADED
                  : CHAT_MARKDOWN_RENDER_REHYPE_PLUGINS
            }
            skipHtml={false}
            components={CHAT_MARKDOWN_COMPONENTS}
            urlTransform={markdownUrlTransform}
          >
            {text}
          </ReactMarkdown>
        </ChatMarkdownTextContext>
      </ChatMarkdownRendererContext>
      {localMediaPreview ? (
        <ExpandedImageDialog
          preview={localMediaPreview}
          onClose={closeLocalMediaPreview}
        />
      ) : null}
    </Root>
  );
}

export default memo(ChatMarkdown);
