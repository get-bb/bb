import { isWindowsHostPath } from "@bb/domain";
import { openApplicationUrl } from "@/lib/application-url";
import { isVideoAttachment } from "@/lib/video-attachments";
import { useRecheckedLocalImageSrc } from "./markdown-local-image-recheck";
import { useRememberedImageSize } from "./markdown-image-sizes";
import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  memo,
  useContext,
  useMemo,
  useState,
  type ComponentPropsWithoutRef,
  type CSSProperties,
  type Dispatch,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
  type SetStateAction,
} from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@bb/shared-ui/context-menu";
import type {
  Components,
  ExtraProps,
  Options as ReactMarkdownOptions,
  UrlTransform,
} from "react-markdown";
import { LazyMarkdownHtml, useMarkdownHtmlSupport } from "./lazy-markdown-html";
import { ImageLightbox } from "./image-lightbox.js";
import { getWrappedImageIndex } from "@bb/shared-ui/lib/image-preview";
import { InlineImageGalleryContext } from "./inline-image-gallery-context.js";
import { WideBlock, WideBlockContext } from "./wide-block.js";
import {
  markdownMayContainMath,
  useRehypeKatex,
  type RehypeKatex,
} from "./markdown-katex-loader.js";
import { CopyButton } from "./copy-button.js";
import { Icon } from "@bb/shared-ui/icon";
import { LINE_WRAP_LABEL } from "@/lib/code-overflow-mode";
import { useContentHoldingToggle } from "@/components/thread/timeline/conversation-message-overflow";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@bb/shared-ui/tooltip";
import { WorkspaceOpenTargetIcon } from "@/components/workspace-open-target/WorkspaceOpenTargetIcon";
import { RouteAnchor } from "./app-route-anchor.js";
import {
  getMarkdownCodeLanguage,
  isMarkdownCodeBlock,
} from "./markdown-code-block.js";
import { highlightMarkdownCode } from "./markdown-code-highlight.js";
import "./markdown-code-highlight.css";
import {
  buildLocalFileAnchorHref,
  classifyMarkdownLink,
  markdownRemarkPlugins,
  prepareMarkdown,
  referenceForInlineCode,
  splitMachinePrefix,
  splitRawThreadIdsInText,
  type MarkdownAbsoluteLocalFileLinkRouting,
  type MarkdownRelativeLocalFileLinkRouting,
} from "@bb/markdown";
import {
  openMarkdownLinkTarget,
  resolveMarkdownHomeFileTarget,
  resolveMarkdownLinkTarget,
  resolveMarkdownLocalFileTarget,
  type MarkdownHomeFileTarget,
  type MarkdownLinkTarget,
  type ResolvedMarkdownLocalFileTarget,
} from "./markdown-link-target.js";
import {
  MarkdownLocalFileContextMenuContext,
  MarkdownLocalFileOpenTargetsContext,
  type MarkdownLinkRouting,
  type MarkdownLocalFileContextMenuItem,
  type MarkdownLocalFileLinkRouting,
  type MarkdownLocalImageRouting,
} from "./markdown-link-routing.js";
import {
  EMPTY_THREAD_MENTIONS,
  ProjectMentionElement,
  ThreadMentionElement,
  ThreadMentionsContext,
} from "./markdown-thread-mentions.js";
import {
  EMPTY_PROMPT_MENTIONS,
  PromptMentionElement,
  PromptMentionsContext,
  type MarkdownPromptMentions,
  type PromptMentionsContextValue,
} from "./markdown-prompt-mentions.js";
import {
  MessageDirectiveElement,
  EMPTY_MOUNTED_MESSAGE_DIRECTIVES,
  MESSAGE_DIRECTIVE_MOUNT_LIMIT,
  MessageDirectiveMountsContext,
  remarkMessageDirectives,
  type MarkdownMessageDirectives,
  type MountedMessageDirective,
} from "./markdown-message-directives.js";
import {
  CodeFencePlaceholder,
  remarkCodeFenceRenderers,
  useCodeFenceLanguages,
  type CodeFenceElementProps,
} from "./markdown-code-fence-renderers.js";
import {
  createMarkdownPieceCache,
  resolveMarkdownPieces,
  type MarkdownPieceRenderConfig,
} from "./markdown-incremental-pieces.js";
import { MarkdownMermaidDiagram } from "./markdown-mermaid-diagram.js";
import { joinHostPath, type PromptTextMention } from "@bb/domain";
import { usePreferredTheme, type Theme } from "@/hooks/useTheme";
import {
  rewriteLocalhostLinkHref,
  useRewriteLocalhostLinksPreference,
} from "@/lib/localhost-link-rewrite-preference";
import { useAppNavigationHost } from "@/lib/app-navigation-host";
import {
  useHostHomeDirectory,
  useHostPathExists,
} from "@/hooks/queries/host-path-queries";
import { useMachineHostId } from "@/hooks/queries/host-queries";
import { cn } from "@bb/shared-ui/lib/utils";
import { COARSE_POINTER_INLINE_ICON_ACTION_CLASS } from "@bb/shared-ui/coarse-pointer-sizing";
import { PromptMentionPill } from "@/components/thread/timeline/ConversationMessageMentions.js";
import {
  RawThreadMentionBatchProvider,
  useRawThreadMentionResources,
} from "@/components/thread/ThreadTitleMentions.js";

interface MarkdownPreviewProps {
  allowHtml?: boolean;
  className?: string;
  content: string;
  imagePolicy?: MarkdownImagePolicy;
  incrementalBlocks?: boolean;
  wideBlockLayout?: "breakout" | "contained";
  linkRouting?: MarkdownLinkRouting;
  threadMentions?: MarkdownThreadMentions;
  promptMentions?: MarkdownPromptMentions;
  messageDirectives?: MarkdownMessageDirectives;
  urlTransform?: UrlTransform;
}

type MarkdownImagePolicy = "alt-text" | "render";

export interface MarkdownThreadMentions {
  mentions: readonly PromptTextMention[];
  preserveSoftBreaks: boolean;
}

export const AUTHORED_MARKDOWN_THREAD_MENTIONS: MarkdownThreadMentions = {
  mentions: [],
  preserveSoftBreaks: false,
};

interface MarkdownAnchorProps
  extends ComponentPropsWithoutRef<"a">, ExtraProps {
  linkRouting?: MarkdownLinkRouting;
  rewriteLocalhostLinks?: boolean;
}

interface MarkdownAnchorElementProps extends MarkdownAnchorProps {
  linkTarget: MarkdownLinkTarget | null;
  rewrittenHref: string | undefined;
}

interface BuildMarkdownComponentsArgs {
  hasFilePaths: boolean;
  hasThreadMentions: boolean;
  hasPromptMentions: boolean;
  hasMessageDirectives: boolean;
}

type MarkdownMediaNode = Parameters<UrlTransform>[2];

interface MarkdownRenderOptions {
  imagePolicy: MarkdownImagePolicy;
  linkRouting: MarkdownLinkRouting | undefined;
  localImageSources: ReadonlySet<string>;
  localVideoNodes: WeakSet<MarkdownMediaNode>;
  preferredTheme: Theme;
  rewriteLocalhostLinks: boolean;
  setExpandedImage: ExpandedMarkdownImageSetter;
  threadMentions: MarkdownThreadMentions | undefined;
}

interface BuildLocalAwareUrlTransformArgs {
  fallbackUrlTransform: UrlTransform | undefined;
  localFileRouting: MarkdownLocalFileLinkRouting | undefined;
  localImageRouting: MarkdownLocalImageRouting | undefined;
  localImageSources: Set<string>;
  localVideoNodes: WeakSet<MarkdownMediaNode>;
}

interface MarkdownImageRendererArgs {
  alt: ComponentPropsWithoutRef<"img">["alt"];
  isLocalImage: boolean;
  sourceOffset: number | undefined;
  imageAttributes: MarkdownImageRenderAttributes;
  setExpandedImage: ExpandedMarkdownImageSetter;
  src: ComponentPropsWithoutRef<"img">["src"];
}

interface ResolveMarkdownSourceMediaArgs {
  media: MarkdownSourceMedia;
  preferredTheme: Theme;
}

interface AreMarkdownAbsoluteLocalFileLinkRoutingsEqualArgs {
  next: MarkdownAbsoluteLocalFileLinkRouting | undefined;
  previous: MarkdownAbsoluteLocalFileLinkRouting | undefined;
}

interface AreMarkdownRelativeLocalFileLinkRoutingsEqualArgs {
  next: MarkdownRelativeLocalFileLinkRouting | undefined;
  previous: MarkdownRelativeLocalFileLinkRouting | undefined;
}

interface AreMarkdownLocalFileLinkRoutingsEqualArgs {
  next: MarkdownLocalFileLinkRouting | undefined;
  previous: MarkdownLocalFileLinkRouting | undefined;
}

interface AreMarkdownLocalImageRoutingsEqualArgs {
  next: MarkdownLocalImageRouting | undefined;
  previous: MarkdownLocalImageRouting | undefined;
}

interface AreMarkdownLinkRoutingsEqualArgs {
  next: MarkdownLinkRouting | undefined;
  previous: MarkdownLinkRouting | undefined;
}

interface AreMarkdownThreadMentionsEqualArgs {
  next: MarkdownThreadMentions | undefined;
  previous: MarkdownThreadMentions | undefined;
}

interface AreMarkdownPromptMentionsEqualArgs {
  next: MarkdownPromptMentions | undefined;
  previous: MarkdownPromptMentions | undefined;
}

interface AreMarkdownMessageDirectivesEqualArgs {
  next: MarkdownMessageDirectives | undefined;
  previous: MarkdownMessageDirectives | undefined;
}

interface ExpandedMarkdownImage {
  imageSources: readonly string[];
  index: number;
  url: string;
}

type ExpandedMarkdownImageSetter = Dispatch<
  SetStateAction<ExpandedMarkdownImage | null>
>;

type MarkdownPreviewPropsEqual = (
  previous: MarkdownPreviewProps,
  next: MarkdownPreviewProps,
) => boolean;
type MarkdownAnchorEvent = ReactMouseEvent<HTMLAnchorElement>;
type MarkdownBlockquoteProps = ComponentPropsWithoutRef<"blockquote"> &
  ExtraProps;
type MarkdownCodeProps = ComponentPropsWithoutRef<"code"> &
  ExtraProps &
  CodeFenceElementProps;
interface MarkdownWrittenFileLinkProps {
  fallback: ReactNode;
  hostId: string;
  inlineCode: boolean;
  label: ReactNode;
  linkRouting: MarkdownLinkRouting;
  localFileRouting: MarkdownLocalFileLinkRouting;
  rewriteLocalhostLinks: boolean;
  written: string;
}

interface MarkdownExistingFileLinkProps extends MarkdownWrittenFileLinkProps {
  target: ResolvedMarkdownLocalFileTarget;
}

interface MarkdownFilePathElementProps {
  children?: ReactNode;
  "data-file-path"?: string;
}

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "bb-file-path": MarkdownFilePathElementProps;
    }
  }
}

interface MarkdownCodeRendererProps extends MarkdownCodeProps {
  imagePolicy: MarkdownImagePolicy;
  linkRouting?: MarkdownLinkRouting;
  preferredTheme: Theme;
  rewriteLocalhostLinks: boolean;
}
type MarkdownHeadingProps = ComponentPropsWithoutRef<"h1"> & ExtraProps;
type MarkdownHrProps = ComponentPropsWithoutRef<"hr"> & ExtraProps;
type MarkdownImageProps = ComponentPropsWithoutRef<"img"> &
  ExtraProps & {
    "data-markdown-image-offset"?: number;
  };
type MarkdownImageRenderAttributes = Omit<
  MarkdownImageProps,
  "alt" | "children" | "className" | "node" | "src"
>;
type MarkdownListItemProps = ComponentPropsWithoutRef<"li"> & ExtraProps;
type MarkdownOrderedListProps = ComponentPropsWithoutRef<"ol"> & ExtraProps;
type MarkdownParagraphProps = ComponentPropsWithoutRef<"p"> & ExtraProps;
type MarkdownPreProps = ComponentPropsWithoutRef<"pre"> & ExtraProps;
type MarkdownSourceMedia = ComponentPropsWithoutRef<"source">["media"];
type MarkdownSourceProps = ComponentPropsWithoutRef<"source"> & ExtraProps;
type MarkdownTableProps = ComponentPropsWithoutRef<"table"> & ExtraProps;
type MarkdownTableCellProps = ComponentPropsWithoutRef<"td"> & ExtraProps;
type MarkdownTableHeadProps = ComponentPropsWithoutRef<"thead"> & ExtraProps;
type MarkdownTableHeaderProps = ComponentPropsWithoutRef<"th"> & ExtraProps;
type MarkdownUnorderedListProps = ComponentPropsWithoutRef<"ul"> & ExtraProps;
type MarkdownRehypePlugins = NonNullable<ReactMarkdownOptions["rehypePlugins"]>;
type MarkdownRemarkPlugins = NonNullable<ReactMarkdownOptions["remarkPlugins"]>;

const MARKDOWN_SOURCE_COLOR_SCHEME_MEDIA_PATTERN =
  /^\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)$/iu;

const MARKDOWN_PLAIN_REHYPE_PLUGINS: MarkdownRehypePlugins = [];

function resolveRehypePlugins({
  rehypeKatex,
}: {
  rehypeKatex: RehypeKatex | null;
}): MarkdownRehypePlugins {
  const base = MARKDOWN_PLAIN_REHYPE_PLUGINS;
  return rehypeKatex === null ? base : [...base, rehypeKatex];
}

function areMarkdownAbsoluteLocalFileLinkRoutingsEqual({
  next,
  previous,
}: AreMarkdownAbsoluteLocalFileLinkRoutingsEqualArgs): boolean {
  if (previous === next) return true;
  if (previous === undefined || next === undefined) return false;
  if (previous.kind !== next.kind) return false;
  if (previous.kind === "trusted-host" || next.kind === "trusted-host") {
    return true;
  }
  return previous.rootPath === next.rootPath;
}

function areMarkdownRelativeLocalFileLinkRoutingsEqual({
  next,
  previous,
}: AreMarkdownRelativeLocalFileLinkRoutingsEqualArgs): boolean {
  if (previous === next) return true;
  if (previous === undefined || next === undefined) return false;
  return (
    previous.baseDir === next.baseDir && previous.rootPath === next.rootPath
  );
}

function areMarkdownLocalFileLinkRoutingsEqual({
  next,
  previous,
}: AreMarkdownLocalFileLinkRoutingsEqualArgs): boolean {
  if (previous === next) return true;
  if (previous === undefined || next === undefined) return false;
  return (
    previous.hostId === next.hostId &&
    previous.onOpenLink === next.onOpenLink &&
    areMarkdownAbsoluteLocalFileLinkRoutingsEqual({
      next: next.absoluteLinks,
      previous: previous.absoluteLinks,
    }) &&
    areMarkdownRelativeLocalFileLinkRoutingsEqual({
      next: next.relativeLinks,
      previous: previous.relativeLinks,
    })
  );
}

function areMarkdownLocalImageRoutingsEqual({
  next,
  previous,
}: AreMarkdownLocalImageRoutingsEqualArgs): boolean {
  if (previous === next) return true;
  if (previous === undefined || next === undefined) return false;
  return (
    previous.imagesOnly === next.imagesOnly &&
    previous.resolveSrc === next.resolveSrc &&
    areMarkdownAbsoluteLocalFileLinkRoutingsEqual({
      next: next.absolutePaths,
      previous: previous.absolutePaths,
    }) &&
    areMarkdownRelativeLocalFileLinkRoutingsEqual({
      next: next.relativePaths,
      previous: previous.relativePaths,
    })
  );
}

function areMarkdownLinkRoutingsEqual({
  next,
  previous,
}: AreMarkdownLinkRoutingsEqualArgs): boolean {
  if (previous === next) return true;
  if (previous === undefined || next === undefined) return false;
  return (
    previous.onOpenLink === next.onOpenLink &&
    areMarkdownLocalFileLinkRoutingsEqual({
      next: next.localFile,
      previous: previous.localFile,
    }) &&
    areMarkdownLocalImageRoutingsEqual({
      next: next.localImage,
      previous: previous.localImage,
    })
  );
}

function areMarkdownThreadMentionsEqual({
  next,
  previous,
}: AreMarkdownThreadMentionsEqualArgs): boolean {
  if (previous === next) return true;
  if (previous === undefined || next === undefined) return false;
  return (
    previous.mentions === next.mentions &&
    previous.preserveSoftBreaks === next.preserveSoftBreaks
  );
}

function areMarkdownPromptMentionsEqual({
  next,
  previous,
}: AreMarkdownPromptMentionsEqualArgs): boolean {
  if (previous === next) return true;
  if (previous === undefined || next === undefined) return false;
  return (
    previous.mentions === next.mentions &&
    previous.resolveMentionLink === next.resolveMentionLink
  );
}

function areMarkdownMessageDirectivesEqual({
  next,
  previous,
}: AreMarkdownMessageDirectivesEqualArgs): boolean {
  if (previous === next) return true;
  if (previous === undefined || next === undefined) return false;
  return (
    previous.registry === next.registry &&
    previous.openWorkspaceFile === next.openWorkspaceFile &&
    previous.message.id === next.message.id &&
    previous.message.threadId === next.message.threadId &&
    previous.message.turnId === next.message.turnId &&
    previous.message.projectId === next.message.projectId
  );
}

const areMarkdownPreviewPropsEqual: MarkdownPreviewPropsEqual = (
  previous,
  next,
) =>
  (previous.allowHtml ?? false) === (next.allowHtml ?? false) &&
  previous.className === next.className &&
  previous.content === next.content &&
  (previous.imagePolicy ?? "render") === (next.imagePolicy ?? "render") &&
  (previous.incrementalBlocks ?? false) === (next.incrementalBlocks ?? false) &&
  previous.urlTransform === next.urlTransform &&
  (previous.wideBlockLayout ?? "breakout") ===
    (next.wideBlockLayout ?? "breakout") &&
  areMarkdownThreadMentionsEqual({
    next: next.threadMentions,
    previous: previous.threadMentions,
  }) &&
  areMarkdownPromptMentionsEqual({
    next: next.promptMentions,
    previous: previous.promptMentions,
  }) &&
  areMarkdownMessageDirectivesEqual({
    next: next.messageDirectives,
    previous: previous.messageDirectives,
  }) &&
  areMarkdownLinkRoutingsEqual({
    next: next.linkRouting,
    previous: previous.linkRouting,
  });

function buildLocalAwareUrlTransform({
  fallbackUrlTransform,
  localFileRouting,
  localImageRouting,
  localImageSources,
  localVideoNodes,
}: BuildLocalAwareUrlTransformArgs): UrlTransform {
  return (value, key, node) => {
    if (key === "href" && localFileRouting !== undefined) {
      if (resolveMarkdownHomeFileTarget(value) !== null) {
        return value;
      }
      const localFile = resolveMarkdownLocalFileTarget(
        value,
        localFileRouting.absoluteLinks,
        localFileRouting.relativeLinks,
      );
      if (localFile !== null) {
        return localFile.href;
      }
    }

    if (
      (key === "src" || (key === "poster" && node.tagName === "video")) &&
      localImageRouting !== undefined &&
      (!localImageRouting.imagesOnly || node.tagName === "img")
    ) {
      const localImage = resolveMarkdownLocalFileTarget(
        value,
        localImageRouting.absolutePaths,
        localImageRouting.relativePaths,
      );
      if (
        localImage !== null &&
        !(
          localImageRouting.absolutePaths.kind === "contained" &&
          localImage.link.path.includes("\\") &&
          !isWindowsHostPath(localImage.link.path)
        )
      ) {
        const src = localImageRouting.resolveSrc(
          localImage.link,
          localImage.sourceKind,
        );
        if (
          node.tagName === "img" &&
          !localImageRouting.imagesOnly &&
          isVideoAttachment({ path: localImage.link.path })
        ) {
          localVideoNodes.add(node);
        }
        localImageSources.add(src);
        return src;
      }
    }

    if (
      key === "href" &&
      node.tagName === "a" &&
      classifyMarkdownLink(value).applicationUrl
    )
      return value;
    return (fallbackUrlTransform ?? defaultUrlTransform)(value, key, node);
  };
}

const markdownLinkGraphemes = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

const MARKDOWN_LOCAL_FILE_LINK_ICON = (
  <Icon
    name="ExternalLink"
    aria-hidden
    className="ml-1 inline size-3 align-[-0.125em] text-subtle-foreground"
  />
);

function appendMarkdownLinkIcon(
  children: ReactNode,
  icon: ReactNode,
): ReactNode {
  let appended = false;
  const append = (node: ReactNode): ReactNode => {
    if (typeof node === "string" || typeof node === "number") {
      const text = String(node);
      const last = markdownLinkGraphemes
        .segment(text)
        .containing(text.trimEnd().length - 1);
      if (!last) return node;
      appended = true;
      return (
        <>
          {text.slice(0, last.index)}
          <span className="whitespace-nowrap">
            {text.slice(last.index)}
            {icon}
          </span>
        </>
      );
    }
    if (isValidElement<{ children?: ReactNode }>(node)) {
      const content = append(node.props.children);
      return appended ? cloneElement(node, undefined, content) : node;
    }
    const nodes: ReactNode[] = Children.toArray(node);
    for (let index = nodes.length - 1; index >= 0 && !appended; index--) {
      nodes[index] = append(nodes[index]);
    }
    return nodes;
  };
  const content = append(children);
  return appended ? (
    content
  ) : (
    <span className="whitespace-nowrap">
      {children}
      {icon}
    </span>
  );
}

function MarkdownAnchor(props: MarkdownAnchorProps) {
  const rewrittenHref = rewriteLocalhostLinkHref({
    currentHostname:
      typeof window === "undefined" ? undefined : window.location.hostname,
    enabled: props.rewriteLocalhostLinks ?? false,
    href: props.href,
  });
  const linkTarget = rewrittenHref
    ? resolveMarkdownLinkTarget({
        currentOrigin:
          typeof window === "undefined" ? null : window.location.origin,
        href: rewrittenHref,
        localFileRouting: props.linkRouting?.localFile,
      })
    : null;
  if (linkTarget?.kind === "home-file") {
    return <MarkdownHomeAnchor {...props} home={linkTarget.home} />;
  }
  const machine =
    linkTarget?.kind === "local-file" ? linkTarget.link.machine : null;
  return machine === null ? (
    <MarkdownAnchorElement
      {...props}
      linkTarget={linkTarget}
      rewrittenHref={rewrittenHref}
    />
  ) : (
    <MarkdownMachineAnchor
      {...props}
      linkTarget={linkTarget}
      machine={machine}
      rewrittenHref={rewrittenHref}
    />
  );
}

function MarkdownHomeAnchor({
  home,
  ...props
}: MarkdownAnchorProps & { home: MarkdownHomeFileTarget }) {
  const hostId = props.linkRouting?.localFile?.hostId ?? null;
  if (home.machine !== null) {
    return (
      <MarkdownMachineHomeAnchor
        {...props}
        home={home}
        machine={home.machine}
      />
    );
  }
  return hostId === null ? (
    <span id={props.id}>{props.children}</span>
  ) : (
    <MarkdownResolvedHomeAnchor {...props} home={home} hostId={hostId} />
  );
}

function MarkdownMachineHomeAnchor({
  machine,
  ...props
}: MarkdownAnchorProps & { home: MarkdownHomeFileTarget; machine: string }) {
  const hostId = useMachineHostId(machine);
  return hostId === null ? (
    <span id={props.id}>{props.children}</span>
  ) : (
    <MarkdownResolvedHomeAnchor {...props} hostId={hostId} />
  );
}

function MarkdownResolvedHomeAnchor({
  home,
  hostId,
  ...props
}: MarkdownAnchorProps & { home: MarkdownHomeFileTarget; hostId: string }) {
  const homeDirectory = useHostHomeDirectory(hostId);
  const path =
    homeDirectory === null
      ? null
      : joinHostPath({
          rootPath: homeDirectory,
          relativePath: home.homeRelativePath,
        });
  return path === null ? (
    <span id={props.id}>{props.children}</span>
  ) : (
    <MarkdownAnchor
      {...props}
      href={home.machine === null ? path : `${home.machine}:${path}`}
    />
  );
}

function MarkdownMachineAnchor({
  machine,
  ...props
}: MarkdownAnchorElementProps & { machine: string }) {
  const hostId = useMachineHostId(machine);
  return hostId === null ? (
    <span id={props.id}>{props.children}</span>
  ) : (
    <MarkdownAnchorElement {...props} />
  );
}

function MarkdownAnchorElement({
  children,
  href: _href,
  linkRouting,
  linkTarget,
  rewriteLocalhostLinks: _rewriteLocalhostLinks,
  rewrittenHref,
  ...anchorProps
}: MarkdownAnchorElementProps) {
  const navigation = useAppNavigationHost();
  const localFileLink =
    linkTarget?.kind === "local-file" ? linkTarget.link : null;
  const anchorHref = buildLocalFileAnchorHref(localFileLink, rewrittenHref);
  const getContextMenuItems = useContext(MarkdownLocalFileContextMenuContext);
  const openTargets = useContext(MarkdownLocalFileOpenTargetsContext);
  if (
    !anchorHref ||
    linkTarget === null ||
    (linkTarget.kind === "fragment" && linkRouting?.headingAnchors !== true)
  ) {
    return <span id={anchorProps.id}>{children}</span>;
  }
  const contextMenuItems =
    localFileLink !== null && getContextMenuItems !== null
      ? getContextMenuItems(localFileLink)
      : null;
  const openTarget =
    localFileLink === null || localFileLink.openTargetId === null
      ? undefined
      : openTargets.find((target) => target.id === localFileLink.openTargetId);
  const handleAnchorClick = (event: MarkdownAnchorEvent) => {
    openMarkdownLinkTarget({
      event,
      linkRouting,
      openApplicationUrl,
      openUrl: ({ href: url }) => navigation.openUrl({ url }),
      target: linkTarget,
    });
  };

  const anchor = (
    <RouteAnchor
      {...anchorProps}
      title={
        anchorProps.title ??
        (openTarget === undefined ? undefined : `Open in ${openTarget.label}`)
      }
      href={anchorHref}
      className={cn(
        "break-words [overflow-wrap:anywhere] underline underline-offset-2",
      )}
      target={linkTarget.kind === "fragment" ? undefined : "_blank"}
      rel="noopener noreferrer"
      onClick={handleAnchorClick}
      onAuxClick={(event) => {
        if (event.button === 1 && linkTarget.kind === "application-url")
          handleAnchorClick(event);
      }}
    >
      {localFileLink
        ? appendMarkdownLinkIcon(
            children,
            openTarget === undefined ? (
              MARKDOWN_LOCAL_FILE_LINK_ICON
            ) : (
              <WorkspaceOpenTargetIcon
                target={openTarget}
                className="ml-1 inline-block size-3.5 align-[-0.2em]"
              />
            ),
          )
        : children}
    </RouteAnchor>
  );
  if (contextMenuItems === null || contextMenuItems.length === 0) {
    return anchor;
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{anchor}</ContextMenuTrigger>
      <ContextMenuContent className="min-w-44">
        {contextMenuItems.map(renderMarkdownLocalFileContextMenuItem)}
      </ContextMenuContent>
    </ContextMenu>
  );
}

function renderMarkdownLocalFileContextMenuItem(
  item: MarkdownLocalFileContextMenuItem,
) {
  if (item.type === "separator") {
    return <ContextMenuSeparator key={item.id} />;
  }
  if (item.type === "submenu") {
    return (
      <ContextMenuSub key={item.id}>
        <ContextMenuSubTrigger>{item.label}</ContextMenuSubTrigger>
        <ContextMenuSubContent className="min-w-44">
          {item.items.map(renderMarkdownLocalFileContextMenuItem)}
        </ContextMenuSubContent>
      </ContextMenuSub>
    );
  }
  return (
    <ContextMenuItem key={item.id} onSelect={item.onSelect}>
      {item.label}
    </ContextMenuItem>
  );
}

export const StreamingMarkdownContext = createContext(false);

const HighlightedLine = memo(function HighlightedLine({
  className,
  html,
}: {
  className: string;
  html: string;
}) {
  return (
    <span className={className} dangerouslySetInnerHTML={{ __html: html }} />
  );
});

function streamingCodeProps(html: string) {
  const children: ReactNode[] = [];
  for (const [index, line] of html.split("\n").entries()) {
    const match = /^<span class="(sh__line[^"]*)">(.*)<\/span>$/u.exec(line);
    if (match === null) {
      return { dangerouslySetInnerHTML: { __html: html } };
    }
    if (children.length > 0) children.push("\n");
    children.push(
      <HighlightedLine key={index} className={match[1]!} html={match[2]!} />,
    );
  }
  return { children };
}

function MarkdownCodeBlock({
  codeProps,
  codeText,
  imagePolicy,
  language,
  preferredTheme,
}: {
  codeProps: ComponentPropsWithoutRef<"code">;
  codeText: string;
  imagePolicy: MarkdownImagePolicy;
  language: string | null;
  preferredTheme: Theme;
}) {
  const [softWrap, setSoftWrap] = useState(false);
  const toggleWrap = useContentHoldingToggle("top", () => {
    setSoftWrap((value) => !value);
  });
  const highlightedHtml = useMemo(
    () =>
      language !== "mermaid"
        ? highlightMarkdownCode({ code: codeText, language })
        : null,
    [language, codeText],
  );
  const streaming = useContext(StreamingMarkdownContext);
  const [mountedWhileStreaming] = useState(streaming);
  const highlightedMarkup = useMemo(() => {
    if (highlightedHtml === null) return null;
    return mountedWhileStreaming
      ? streamingCodeProps(highlightedHtml)
      : { dangerouslySetInnerHTML: { __html: highlightedHtml } };
  }, [highlightedHtml, mountedWhileStreaming]);
  if (language === "mermaid" && imagePolicy === "render") {
    return (
      <MarkdownMermaidDiagram
        preferredTheme={preferredTheme}
        source={codeText}
      />
    );
  }

  return (
    <div className="my-2 overflow-hidden rounded-md border border-border bg-surface-recessed">
      <div
        data-clipboard-ignore
        className="flex items-center justify-between pl-3 pr-1.5 pt-1.5"
      >
        <span className="font-mono text-xs uppercase text-muted-foreground">
          {language ?? ""}
        </span>
        <div className="flex items-center gap-0.5 max-md:pointer-coarse:gap-5">
          <TooltipProvider delayDuration={300}>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-pressed={softWrap}
                  aria-label={LINE_WRAP_LABEL}
                  onClick={toggleWrap}
                  className={cn(
                    "inline-flex size-5 cursor-pointer items-center justify-center text-muted-foreground transition-colors hover:text-foreground aria-pressed:text-foreground",
                    COARSE_POINTER_INLINE_ICON_ACTION_CLASS,
                  )}
                >
                  <Icon name="TextWrap" className="size-3" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{LINE_WRAP_LABEL}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
          <CopyButton
            text={codeText}
            label="Copy code"
            className={COARSE_POINTER_INLINE_ICON_ACTION_CLASS}
          />
        </div>
      </div>
      <pre
        className={cn(
          "bb-code-highlight px-3 pb-3 pt-1",
          softWrap
            ? "whitespace-pre-wrap [overflow-wrap:anywhere]"
            : "overflow-x-auto",
        )}
      >
        {highlightedMarkup === null ? (
          <code className="font-mono text-xs" {...codeProps}>
            {codeText}
          </code>
        ) : (
          <code
            className={cn(
              "font-mono text-xs",
              language ? `language-${language}` : "",
            )}
            {...highlightedMarkup}
            {...codeProps}
          />
        )}
      </pre>
    </div>
  );
}

function MarkdownCode({
  className: codeClassName,
  children,
  imagePolicy,
  linkRouting,
  node: _node,
  preferredTheme,
  rewriteLocalhostLinks,
  "data-code-fence-offset": codeFenceOffset,
  "data-code-fence-closed": codeFenceClosed,
  ...props
}: MarkdownCodeRendererProps) {
  const rawCodeText = typeof children === "string" ? children : "";
  const language = getMarkdownCodeLanguage({ className: codeClassName });
  const isBlock = isMarkdownCodeBlock({ codeText: rawCodeText, language });
  const codeText = rawCodeText.replace(/\n$/, "");
  if (isBlock) {
    const original = (
      <MarkdownCodeBlock
        codeProps={props}
        codeText={codeText}
        imagePolicy={imagePolicy}
        language={language}
        preferredTheme={preferredTheme}
      />
    );
    return codeFenceOffset === undefined || language === null ? (
      original
    ) : (
      <CodeFencePlaceholder
        closed={codeFenceClosed === "true"}
        code={codeText}
        language={language}
        offset={Number(codeFenceOffset)}
        original={original}
      />
    );
  }

  const code = (
    <code
      className="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-xs"
      {...props}
    >
      {children}
    </code>
  );
  const localFileRouting = linkRouting?.localFile;
  if (
    linkRouting === undefined ||
    localFileRouting === undefined ||
    referenceForInlineCode(codeText)?.kind !== "file"
  ) {
    return code;
  }
  return renderWrittenFile({
    fallback: code,
    hostId: localFileRouting.hostId,
    inlineCode: true,
    label: codeText,
    linkRouting,
    localFileRouting,
    rewriteLocalhostLinks,
    written: codeText,
  });
}

function MarkdownFilePathElement({
  children,
  "data-file-path": written,
}: MarkdownFilePathElementProps) {
  const { linkRouting, rewriteLocalhostLinks } = useMarkdownRenderOptions();
  const localFileRouting = linkRouting?.localFile;
  if (
    written === undefined ||
    linkRouting === undefined ||
    localFileRouting === undefined
  ) {
    return children;
  }
  return renderWrittenFile({
    fallback: children,
    hostId: localFileRouting.hostId,
    inlineCode: false,
    label: children,
    linkRouting,
    localFileRouting,
    rewriteLocalhostLinks,
    written,
  });
}

function resolveWrittenFileLink(
  props: MarkdownWrittenFileLinkProps,
  href: string,
): ReactNode {
  const target = resolveMarkdownLocalFileTarget(
    href,
    props.localFileRouting.absoluteLinks,
    props.localFileRouting.relativeLinks,
  );
  return target === null ? (
    props.fallback
  ) : (
    <MarkdownExistingFileLink {...props} target={target} />
  );
}

function renderWrittenFile({
  hostId,
  ...props
}: Omit<MarkdownWrittenFileLinkProps, "hostId"> & {
  hostId: string | null;
}): ReactNode {
  const prefixed = splitMachinePrefix(props.written);
  if (prefixed !== null) {
    return (
      <MarkdownMachineFileLink
        {...props}
        machine={prefixed.machine}
        path={prefixed.rest}
      />
    );
  }
  return hostId === null
    ? props.fallback
    : renderWrittenFileLink({ ...props, hostId }, null, props.written);
}

function MarkdownMachineFileLink({
  machine,
  path,
  ...props
}: Omit<MarkdownWrittenFileLinkProps, "hostId"> & {
  machine: string;
  path: string;
}) {
  const hostId = useMachineHostId(machine);
  return hostId === null
    ? props.fallback
    : renderWrittenFileLink({ ...props, hostId }, machine, path);
}

function renderWrittenFileLink(
  props: MarkdownWrittenFileLinkProps,
  machine: string | null,
  path: string,
): ReactNode {
  return path.startsWith("~/") ? (
    <MarkdownHomeFileLink {...props} homePath={path} machine={machine} />
  ) : (
    resolveWrittenFileLink(props, props.written)
  );
}

function MarkdownHomeFileLink({
  homePath,
  machine,
  ...props
}: MarkdownWrittenFileLinkProps & {
  homePath: string;
  machine: string | null;
}) {
  const homeDirectory = useHostHomeDirectory(props.hostId);
  const path =
    homeDirectory === null
      ? null
      : joinHostPath({
          rootPath: homeDirectory,
          relativePath: homePath.slice(2),
        });
  return path === null
    ? props.fallback
    : resolveWrittenFileLink(
        props,
        machine === null ? path : `${machine}:${path}`,
      );
}

function MarkdownExistingFileLink({
  fallback,
  hostId,
  inlineCode,
  label,
  linkRouting,
  rewriteLocalhostLinks,
  target,
}: MarkdownExistingFileLinkProps) {
  const exists = useHostPathExists(hostId, target.link.path);
  if (!exists) {
    return fallback;
  }
  return (
    <MarkdownAnchor
      {...(inlineCode ? { "data-clipboard-inline-code": "" } : {})}
      href={target.href}
      linkRouting={linkRouting}
      rewriteLocalhostLinks={rewriteLocalhostLinks}
    >
      {label}
    </MarkdownAnchor>
  );
}

function MarkdownPre({ children }: MarkdownPreProps) {
  return <>{children}</>;
}

function MarkdownH1({ children, id }: MarkdownHeadingProps) {
  return (
    <h1 id={id} className="mb-2 mt-4 text-lg font-semibold first:mt-0">
      {children}
    </h1>
  );
}

function MarkdownH2({ children, id }: MarkdownHeadingProps) {
  return (
    <h2 id={id} className="mb-2 mt-4 text-base font-semibold first:mt-0">
      {children}
    </h2>
  );
}

function MarkdownH3({ children, id }: MarkdownHeadingProps) {
  return (
    <h3 id={id} className="mb-2 mt-3 text-sm font-semibold first:mt-0">
      {children}
    </h3>
  );
}

function MarkdownH4({ children, id }: MarkdownHeadingProps) {
  return (
    <h4 id={id} className="mb-1 mt-3 text-sm font-medium first:mt-0">
      {children}
    </h4>
  );
}

function MarkdownH5({ children, id }: MarkdownHeadingProps) {
  return (
    <h5
      id={id}
      className="mb-1 mt-2 text-sm font-semibold uppercase text-muted-foreground first:mt-0"
    >
      {children}
    </h5>
  );
}

function MarkdownH6({ children, id }: MarkdownHeadingProps) {
  return (
    <h6
      id={id}
      className="mb-1 mt-2 text-xs font-semibold uppercase text-muted-foreground first:mt-0"
    >
      {children}
    </h6>
  );
}

function MarkdownParagraph({
  children,
  className: _className,
  node: _node,
  ...paragraphProps
}: MarkdownParagraphProps) {
  return (
    <p {...paragraphProps} className="mb-2 last:mb-0">
      {children}
    </p>
  );
}

function MarkdownUnorderedList({ children }: MarkdownUnorderedListProps) {
  return <ul className="mb-2 list-disc pl-5">{children}</ul>;
}

function MarkdownOrderedList({
  children,
  className: _className,
  node,
  ...orderedListProps
}: MarkdownOrderedListProps) {
  const itemCount =
    node?.children.filter(
      (child) => child.type === "element" && child.tagName === "li",
    ).length ?? Children.toArray(children).filter(isValidElement).length;
  const start = orderedListProps.start ?? 1;
  const markerDigits = Math.max(
    String(start).length,
    String(start + Math.max(0, itemCount - 1)).length,
  );
  const style: CSSProperties & { "--markdown-list-marker-digits": number } = {
    "--markdown-list-marker-digits": markerDigits,
    paddingInlineStart:
      "calc(var(--spacing) * 5 + (var(--markdown-list-marker-digits) - 1) * 1ch)",
  };
  return (
    <ol {...orderedListProps} className="mb-2 list-decimal pl-5" style={style}>
      {children}
    </ol>
  );
}

function MarkdownListItem({ children, className }: MarkdownListItemProps) {
  return <li className={cn("mb-1", className)}>{children}</li>;
}

function MarkdownBlockquote({ children }: MarkdownBlockquoteProps) {
  return (
    <blockquote className="my-2 border-l-2 border-surface-selected-border pl-3 text-muted-foreground">
      {children}
    </blockquote>
  );
}

function MarkdownTable({ children }: MarkdownTableProps) {
  return (
    <WideBlock fit="content" className="my-2">
      <table className="border border-border">{children}</table>
    </WideBlock>
  );
}

function MarkdownTableHead({ children }: MarkdownTableHeadProps) {
  return <thead className="bg-surface-recessed">{children}</thead>;
}

function MarkdownTableHeader({ children, style }: MarkdownTableHeaderProps) {
  return (
    <th
      className="border border-border px-2 py-1 text-left font-medium"
      style={style}
    >
      {children}
    </th>
  );
}

function MarkdownTableCell({ children, style }: MarkdownTableCellProps) {
  return (
    <td className="border border-border px-2 py-1" style={style}>
      {children}
    </td>
  );
}

type ReservedMarkdownImageStyle = CSSProperties &
  Record<"--markdown-image-width" | "--markdown-image-height", string>;

function MarkdownRenderedImage({
  alt,
  isLocalImage,
  sourceOffset,
  imageAttributes,
  setExpandedImage,
  src,
}: MarkdownImageRendererArgs) {
  const openGallery = useContext(InlineImageGalleryContext);
  const sourceUrl = typeof src === "string" ? src : "";
  const imageUrl = useRecheckedLocalImageSrc(sourceUrl, isLocalImage);
  const remembered = useRememberedImageSize(sourceUrl);
  const size = remembered.size;
  const authorSized =
    imageAttributes.width !== undefined ||
    imageAttributes.height !== undefined ||
    imageAttributes.style !== undefined;
  const reservedStyle: ReservedMarkdownImageStyle | null =
    size === null || authorSized
      ? null
      : {
          "--markdown-image-width": String(size.width),
          "--markdown-image-height": String(size.height),
        };
  const awaitingSize = !authorSized && remembered.awaitingSize;
  const knowsBox =
    reservedStyle !== null ||
    (imageAttributes.width !== undefined &&
      imageAttributes.height !== undefined);
  if (!imageUrl) return null;
  return (
    <img
      {...imageAttributes}
      {...(reservedStyle !== null && size !== null
        ? { width: size.width, height: size.height }
        : null)}
      src={imageUrl}
      alt={typeof alt === "string" ? alt : "Image"}
      className={cn(
        "my-2 max-h-[max(384px,50vh)] max-w-full cursor-zoom-in object-contain",
        reservedStyle !== null &&
          "aspect-[var(--markdown-image-width)/var(--markdown-image-height)] h-auto w-[min(100%,calc(var(--markdown-image-width)*1px),calc(max(384px,50vh)*var(--markdown-image-width)/var(--markdown-image-height)))] [contain-intrinsic-size:calc(var(--markdown-image-width)*1px)_calc(var(--markdown-image-height)*1px)] [contain:size]",
        awaitingSize && "[contain-intrinsic-size:0_0] [contain:size]",
      )}
      style={reservedStyle ?? imageAttributes.style}
      loading={knowsBox ? "lazy" : "eager"}
      data-markdown-image=""
      data-markdown-image-offset={sourceOffset}
      onLoad={remembered.onLoad}
      onError={remembered.onError}
      onClick={(event) => {
        if (openGallery) {
          openGallery(event.currentTarget);
          return;
        }
        const markdownElement = event.currentTarget.closest(
          "[data-markdown-preview]",
        );
        const images = Array.from(
          markdownElement?.querySelectorAll("img") ?? [],
        );
        const imageIndex = images.indexOf(event.currentTarget);
        const imageSources = images.map(
          (image) => image.getAttribute("src") ?? image.src,
        );
        setExpandedImage({
          imageSources,
          index: imageIndex,
          url: event.currentTarget.getAttribute("src") ?? imageUrl,
        });
      }}
    />
  );
}

function MarkdownHr(_props: MarkdownHrProps) {
  return <hr className="my-4 border-t border-border" />;
}

function parseMarkdownSourceColorScheme(media: string): Theme | null {
  const match = MARKDOWN_SOURCE_COLOR_SCHEME_MEDIA_PATTERN.exec(media);
  const colorScheme = match?.[1];
  if (colorScheme === "dark" || colorScheme === "light") {
    return colorScheme;
  }
  return null;
}

function resolveMarkdownSourceMedia({
  media,
  preferredTheme,
}: ResolveMarkdownSourceMediaArgs): MarkdownSourceMedia {
  if (!media) return media;

  const colorScheme = parseMarkdownSourceColorScheme(media);
  if (!colorScheme) return media;

  return colorScheme === preferredTheme ? "all" : "not all";
}

const EMPTY_THREAD_IDS: readonly string[] = [];

const MarkdownRenderOptionsContext =
  createContext<MarkdownRenderOptions | null>(null);

function useMarkdownRenderOptions(): MarkdownRenderOptions {
  const options = useContext(MarkdownRenderOptionsContext);
  if (options === null) {
    throw new Error("Markdown components must render inside MarkdownPreview");
  }
  return options;
}

interface RawThreadIdLabelCandidate {
  end: number;
  start: number;
  threadId: string;
}

function flattenMarkdownLinkLabel(node: ReactNode): {
  codeRanges: ReadonlyArray<{ end: number; start: number }>;
  text: string;
} {
  const codeRanges: Array<{ end: number; start: number }> = [];
  let text = "";
  const append = (child: ReactNode): void => {
    if (typeof child === "string" || typeof child === "number") {
      text += String(child);
      return;
    }
    if (!isValidElement(child)) {
      Children.forEach(child, append);
      return;
    }
    const element = child as ReactElement<{ children?: ReactNode }>;
    const isCode =
      element.type === "code" || element.type === MarkdownCodeRenderer;
    const start = text.length;
    append(element.props.children);
    if (isCode && text.length > start) {
      codeRanges.push({ start, end: text.length });
    }
  };
  append(node);
  return { codeRanges, text };
}

function rawThreadIdLabelCandidates(
  node: ReactNode,
): RawThreadIdLabelCandidate[] {
  const flattened = flattenMarkdownLinkLabel(node);
  const candidates: RawThreadIdLabelCandidate[] = [];
  let offset = 0;
  for (const segment of splitRawThreadIdsInText(flattened.text)) {
    const start = offset;
    const end = start + segment.text.length;
    offset = end;
    if (
      segment.rawThreadId === null ||
      flattened.codeRanges.some(
        (range) => start < range.end && end > range.start,
      )
    ) {
      continue;
    }
    candidates.push({ start, end, threadId: segment.rawThreadId });
  }
  return candidates;
}

function renderLiftedMarkdownLinkLabel(
  node: ReactNode,
  anchorProps: Omit<MarkdownAnchorProps, "children">,
  candidates: readonly RawThreadIdLabelCandidate[],
  resourceById: ReadonlyMap<string, PromptTextMention["resource"]>,
  cursor: { value: number },
): ReactNode {
  if (typeof node === "string" || typeof node === "number") {
    const text = String(node);
    const start = cursor.value;
    const end = start + text.length;
    cursor.value = end;
    const containedCandidates = candidates.filter(
      (candidate) => candidate.start >= start && candidate.end <= end,
    );
    if (containedCandidates.length === 0) {
      return <MarkdownAnchor {...anchorProps}>{text}</MarkdownAnchor>;
    }
    const rendered: ReactNode[] = [];
    let localCursor = 0;
    for (const candidate of containedCandidates) {
      const candidateStart = candidate.start - start;
      const candidateEnd = candidate.end - start;
      if (candidateStart > localCursor) {
        rendered.push(
          <MarkdownAnchor key={`text:${localCursor}`} {...anchorProps}>
            {text.slice(localCursor, candidateStart)}
          </MarkdownAnchor>,
        );
      }
      const resource = resourceById.get(candidate.threadId);
      if (resource !== undefined) {
        rendered.push(
          <PromptMentionPill
            key={`${candidate.threadId}:${candidateStart}`}
            resource={resource}
            serializedText={candidate.threadId}
          />,
        );
      }
      localCursor = candidateEnd;
    }
    if (localCursor < text.length) {
      rendered.push(
        <MarkdownAnchor key={`text:${localCursor}`} {...anchorProps}>
          {text.slice(localCursor)}
        </MarkdownAnchor>,
      );
    }
    return rendered;
  }
  if (!isValidElement(node)) {
    return Children.map(node, (child) =>
      renderLiftedMarkdownLinkLabel(
        child,
        anchorProps,
        candidates,
        resourceById,
        cursor,
      ),
    );
  }
  if (node.type === "code" || node.type === MarkdownCodeRenderer) {
    cursor.value += flattenMarkdownLinkLabel(node).text.length;
    return <MarkdownAnchor {...anchorProps}>{node}</MarkdownAnchor>;
  }
  const element = node as ReactElement<{ children?: ReactNode }>;
  return cloneElement(
    element,
    undefined,
    renderLiftedMarkdownLinkLabel(
      element.props.children,
      anchorProps,
      candidates,
      resourceById,
      cursor,
    ),
  );
}

function MarkdownLink(props: MarkdownAnchorProps) {
  const { linkRouting, rewriteLocalhostLinks, threadMentions } =
    useMarkdownRenderOptions();
  const { children, ...elementProps } = props;
  const anchorProps = {
    ...elementProps,
    linkRouting,
    rewriteLocalhostLinks,
  };
  const candidates = useMemo(
    () =>
      threadMentions === undefined ? [] : rawThreadIdLabelCandidates(children),
    [children, threadMentions],
  );
  const candidateThreadIds = useMemo(
    () =>
      candidates.length === 0
        ? EMPTY_THREAD_IDS
        : [...new Set(candidates.map((candidate) => candidate.threadId))],
    [candidates],
  );
  const resourceById = useRawThreadMentionResources(candidateThreadIds);
  const resolvedCandidates = candidates.filter((candidate) =>
    resourceById.has(candidate.threadId),
  );
  if (resolvedCandidates.length > 0) {
    return (
      <>
        {renderLiftedMarkdownLinkLabel(
          children,
          anchorProps,
          resolvedCandidates,
          resourceById,
          { value: 0 },
        )}
      </>
    );
  }
  return <MarkdownAnchor {...anchorProps}>{children}</MarkdownAnchor>;
}

function MarkdownCodeRenderer(props: MarkdownCodeProps) {
  const { imagePolicy, linkRouting, preferredTheme, rewriteLocalhostLinks } =
    useMarkdownRenderOptions();
  return (
    <MarkdownCode
      {...props}
      imagePolicy={imagePolicy}
      linkRouting={linkRouting}
      preferredTheme={preferredTheme}
      rewriteLocalhostLinks={rewriteLocalhostLinks}
    />
  );
}

function MarkdownImage({
  src,
  alt,
  className: _className,
  node,
  "data-markdown-image-offset": pieceOffset,
  ...imageAttributes
}: MarkdownImageProps) {
  const { imagePolicy, localImageSources, localVideoNodes, setExpandedImage } =
    useMarkdownRenderOptions();
  if (imagePolicy === "alt-text") {
    return (
      <span data-markdown-image-fallback="">
        [Image: {typeof alt === "string" && alt.length > 0 ? alt : "image"}]
      </span>
    );
  }
  if (node !== undefined && localVideoNodes.has(node)) {
    return <MarkdownVideo src={src} aria-label={alt} />;
  }
  const sourceOffset = pieceOffset ?? node?.position?.start.offset;
  return (
    <MarkdownRenderedImage
      alt={alt}
      isLocalImage={typeof src === "string" && localImageSources.has(src)}
      sourceOffset={sourceOffset}
      imageAttributes={imageAttributes}
      setExpandedImage={setExpandedImage}
      src={src}
    />
  );
}

function MarkdownVideo({
  node: _node,
  children,
  src,
  poster,
  controls = true,
  playsInline = true,
  preload = "metadata",
  width,
  height,
  title,
  "aria-label": label,
}: ComponentPropsWithoutRef<"video"> & ExtraProps) {
  const { imagePolicy } = useMarkdownRenderOptions();
  if (imagePolicy === "alt-text") {
    return <span>[Video: {label || title || "video"}]</span>;
  }
  return (
    <video
      src={src}
      poster={poster}
      aria-label={label || title || "Video"}
      controls={controls}
      playsInline={playsInline}
      preload={preload}
      width={width}
      height={height}
      className="my-2 max-h-[max(384px,50vh)] max-w-full"
    >
      {children}
    </video>
  );
}

function MarkdownSource({
  media,
  node: _node,
  ...sourceProps
}: MarkdownSourceProps) {
  const { imagePolicy, preferredTheme } = useMarkdownRenderOptions();
  if (imagePolicy === "alt-text") {
    return null;
  }
  return (
    <source
      {...sourceProps}
      media={resolveMarkdownSourceMedia({ media, preferredTheme })}
    />
  );
}

function buildMarkdownComponents({
  hasFilePaths,
  hasThreadMentions,
  hasPromptMentions,
  hasMessageDirectives,
}: BuildMarkdownComponentsArgs): Components {
  const components: Components = {
    a: MarkdownLink,
    blockquote: MarkdownBlockquote,
    code: MarkdownCodeRenderer,
    h1: MarkdownH1,
    h2: MarkdownH2,
    h3: MarkdownH3,
    h4: MarkdownH4,
    h5: MarkdownH5,
    h6: MarkdownH6,
    hr: MarkdownHr,
    img: MarkdownImage,
    li: MarkdownListItem,
    ol: MarkdownOrderedList,
    p: MarkdownParagraph,
    pre: MarkdownPre,
    source: MarkdownSource,
    video: MarkdownVideo,
    table: MarkdownTable,
    td: MarkdownTableCell,
    th: MarkdownTableHeader,
    thead: MarkdownTableHead,
    ul: MarkdownUnorderedList,
  };

  if (hasFilePaths) {
    components["bb-file-path"] = MarkdownFilePathElement;
  }

  if (hasThreadMentions) {
    components["bb-thread-mention"] = ThreadMentionElement;
    components["bb-project-mention"] = ProjectMentionElement;
  }

  if (hasPromptMentions) {
    components["bb-prompt-mention"] = PromptMentionElement;
  }

  if (hasMessageDirectives) {
    components["bb-message-directive"] = MessageDirectiveElement;
  }

  return components;
}

function MarkdownFrontmatter({ source }: { source: string }) {
  const lines = source.split("\n").filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    return null;
  }
  return (
    <div className="mb-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 border-l-2 border-border pl-3 text-xs leading-relaxed text-muted-foreground">
      {lines.map((line, index) => {
        const separator = line.indexOf(":");
        if (separator > 0 && !/^[\s-]/.test(line)) {
          const key = line.slice(0, separator).trim();
          const value = line.slice(separator + 1).trim();
          return (
            <div key={index} className="contents">
              <span className="font-medium text-muted-foreground/70">
                {key}
              </span>
              <span className="min-w-0 break-words">{value}</span>
            </div>
          );
        }
        return (
          <div
            key={index}
            className="col-span-2 whitespace-pre-wrap break-words text-muted-foreground/80"
          >
            {line}
          </div>
        );
      })}
    </div>
  );
}

function MarkdownPreviewComponent({
  allowHtml = false,
  className,
  content,
  imagePolicy = "render",
  incrementalBlocks = false,
  wideBlockLayout = "breakout",
  linkRouting,
  threadMentions,
  promptMentions,
  messageDirectives,
  urlTransform,
}: MarkdownPreviewProps) {
  const preferredTheme = usePreferredTheme();
  const [rewriteLocalhostLinks] = useRewriteLocalhostLinksPreference();
  const [expandedImage, setExpandedImage] =
    useState<ExpandedMarkdownImage | null>(null);
  const [markdownPieceCache] = useState(createMarkdownPieceCache);
  const mayRenderHtml = allowHtml && content.includes("<");
  const loadedHtmlSupport = useMarkdownHtmlSupport();
  const htmlSupport = allowHtml ? loadedHtmlSupport : null;
  const usesIncrementalBlocks =
    incrementalBlocks &&
    promptMentions === undefined &&
    !(mayRenderHtml && htmlSupport === null);
  const localFileRouting = linkRouting?.localFile;
  const localImageRouting = linkRouting?.localImage;
  const normalizeLocalFileLinks =
    localFileRouting !== undefined || localImageRouting !== undefined;
  const preparedMarkdown = useMemo(
    () =>
      prepareMarkdown(content, {
        localFileLinks: normalizeLocalFileLinks,
        promptMentions: promptMentions?.mentions ?? null,
      }),
    [content, normalizeLocalFileLinks, promptMentions],
  );
  const preparedPromptMentions = preparedMarkdown.promptMentions;
  const resolvedPromptMentions = useMemo<
    PromptMentionsContextValue | undefined
  >(
    () =>
      promptMentions && preparedPromptMentions
        ? {
            mentions: preparedPromptMentions,
            resolveMentionLink: promptMentions.resolveMentionLink,
          }
        : undefined,
    [promptMentions, preparedPromptMentions],
  );
  const { frontmatter, body } = preparedMarkdown;
  const messageDirectiveMounts = useMemo(() => {
    if (messageDirectives === undefined) {
      return null;
    }
    const mounts: MountedMessageDirective[] = [];
    return {
      mounts,
      message: messageDirectives.message,
      openWorkspaceFile: messageDirectives.openWorkspaceFile,
      registry: messageDirectives.registry,
    };
  }, [messageDirectives]);
  const hasMessageDirectives = messageDirectiveMounts !== null;
  const headingAnchors = linkRouting?.headingAnchors === true;
  const hasFilePaths = localFileRouting !== undefined;
  const hasThreadMentions = threadMentions !== undefined;
  const hasPromptMentions = resolvedPromptMentions !== undefined;
  const markdownComponents = useMemo(
    () =>
      buildMarkdownComponents({
        hasFilePaths,
        hasThreadMentions,
        hasPromptMentions,
        hasMessageDirectives,
      }),
    [hasFilePaths, hasThreadMentions, hasPromptMentions, hasMessageDirectives],
  );
  const { localImageSources, localVideoNodes, resolvedUrlTransform } =
    useMemo(() => {
      const sources = new Set<string>();
      const videoNodes = new WeakSet<MarkdownMediaNode>();
      return {
        localImageSources: sources,
        localVideoNodes: videoNodes,
        resolvedUrlTransform: buildLocalAwareUrlTransform({
          fallbackUrlTransform: urlTransform,
          localFileRouting,
          localImageRouting,
          localImageSources: sources,
          localVideoNodes: videoNodes,
        }),
      };
    }, [localFileRouting, localImageRouting, urlTransform]);
  const markdownRenderOptions = useMemo<MarkdownRenderOptions>(
    () => ({
      imagePolicy,
      linkRouting,
      localImageSources,
      localVideoNodes,
      preferredTheme,
      rewriteLocalhostLinks,
      setExpandedImage,
      threadMentions,
    }),
    [
      imagePolicy,
      linkRouting,
      localImageSources,
      localVideoNodes,
      preferredTheme,
      rewriteLocalhostLinks,
      threadMentions,
    ],
  );
  const baseRemarkPlugins = markdownRemarkPlugins({
    breaks:
      threadMentions?.preserveSoftBreaks === true ||
      promptMentions !== undefined,
    directives: hasMessageDirectives,
    filePaths: hasFilePaths,
    headingIds: headingAnchors,
    promptMentions: promptMentions !== undefined,
    threadMentions: threadMentions !== undefined,
  });
  const codeFenceRegistry = useCodeFenceLanguages();
  const remarkPlugins = useMemo((): MarkdownRemarkPlugins => {
    const plugins: MarkdownRemarkPlugins = [...baseRemarkPlugins];
    if (messageDirectiveMounts !== null) {
      plugins.push([
        remarkMessageDirectives,
        {
          indexBase: 0,
          limit: MESSAGE_DIRECTIVE_MOUNT_LIMIT,
          mounts: messageDirectiveMounts.mounts,
          registry: messageDirectiveMounts.registry,
        },
      ]);
    }
    if (codeFenceRegistry !== null) {
      plugins.push([
        remarkCodeFenceRenderers,
        { registry: codeFenceRegistry, sourceOffset: 0 },
      ]);
    }
    return plugins;
  }, [baseRemarkPlugins, messageDirectiveMounts, codeFenceRegistry]);

  const rehypeKatex = useRehypeKatex(markdownMayContainMath(body));
  const rehypePlugins = useMemo(
    () => resolveRehypePlugins({ rehypeKatex }),
    [rehypeKatex],
  );

  const markdownPieceRenderConfig = useMemo(
    (): MarkdownPieceRenderConfig => ({
      codeFenceRendererRegistry: codeFenceRegistry,
      components: markdownComponents,
      html: htmlSupport,
      messageDirectiveRegistry: messageDirectiveMounts?.registry ?? null,
      rehypePlugins,
      remarkPlugins: baseRemarkPlugins,
      urlTransform: resolvedUrlTransform,
    }),
    [
      htmlSupport,
      codeFenceRegistry,
      markdownComponents,
      messageDirectiveMounts,
      rehypePlugins,
      baseRemarkPlugins,
      resolvedUrlTransform,
    ],
  );
  const markdownPieces = usesIncrementalBlocks
    ? resolveMarkdownPieces(markdownPieceCache, markdownPieceRenderConfig, body)
    : null;
  const rendersHtml = mayRenderHtml && markdownPieces === null;

  const Markdown = rendersHtml ? LazyMarkdownHtml : ReactMarkdown;
  const renderedMarkdown =
    markdownPieces === null ? (
      <Markdown
        rehypePlugins={rehypePlugins}
        remarkPlugins={remarkPlugins}
        components={markdownComponents}
        urlTransform={resolvedUrlTransform}
      >
        {body}
      </Markdown>
    ) : (
      markdownPieces.children
    );

  const imageSources = expandedImage?.imageSources ?? [];
  const expandedImageIndex = expandedImage?.index ?? -1;
  const hasImageNavigation =
    expandedImageIndex !== -1 && imageSources.length > 1;
  const stepExpandedImage = (direction: "previous" | "next") => {
    if (expandedImageIndex === -1) return;
    const nextIndex = getWrappedImageIndex({
      currentIndex: expandedImageIndex,
      direction,
      itemCount: imageSources.length,
    });
    const nextImageSource = imageSources[nextIndex];
    setExpandedImage(
      nextImageSource === undefined
        ? null
        : { imageSources, index: nextIndex, url: nextImageSource },
    );
  };

  return (
    <>
      <div
        data-markdown-preview=""
        className={cn(
          "max-w-none break-words text-sm leading-relaxed text-foreground [&_[id]]:scroll-mt-12",
          className,
        )}
      >
        {frontmatter !== null ? (
          <MarkdownFrontmatter source={frontmatter} />
        ) : null}
        <MessageDirectiveMountsContext.Provider
          value={{
            mounts:
              markdownPieces?.mounts ??
              messageDirectiveMounts?.mounts ??
              EMPTY_MOUNTED_MESSAGE_DIRECTIVES,
            render: messageDirectiveMounts,
          }}
        >
          <WideBlockContext.Provider value={wideBlockLayout === "breakout"}>
            <MarkdownRenderOptionsContext.Provider
              value={markdownRenderOptions}
            >
              <ThreadMentionsContext.Provider
                value={threadMentions?.mentions ?? EMPTY_THREAD_MENTIONS}
              >
                <PromptMentionsContext.Provider
                  value={resolvedPromptMentions ?? EMPTY_PROMPT_MENTIONS}
                >
                  {threadMentions === undefined ? (
                    renderedMarkdown
                  ) : (
                    <RawThreadMentionBatchProvider>
                      {renderedMarkdown}
                    </RawThreadMentionBatchProvider>
                  )}
                </PromptMentionsContext.Provider>
              </ThreadMentionsContext.Provider>
            </MarkdownRenderOptionsContext.Provider>
          </WideBlockContext.Provider>
        </MessageDirectiveMountsContext.Provider>
      </div>

      <ImageLightbox
        imageSrc={expandedImage?.url ?? null}
        imageAlt="Expanded image"
        title="Expanded image preview"
        hasMultipleImages={hasImageNavigation}
        onPrevious={() => stepExpandedImage("previous")}
        onNext={() => stepExpandedImage("next")}
        onClose={() => setExpandedImage(null)}
      />
    </>
  );
}

export const MarkdownPreview = memo(
  MarkdownPreviewComponent,
  areMarkdownPreviewPropsEqual,
);
MarkdownPreview.displayName = "MarkdownPreview";
