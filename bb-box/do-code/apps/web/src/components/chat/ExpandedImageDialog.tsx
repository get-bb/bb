import {
  memo,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type KeyboardEvent,
} from "react";
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "~/lib/icons";
import { Image as ImageGlyph, Text as TextGlyph } from "~/lib/iconNodes";
import { Dialog } from "@astryxdesign/core/Dialog";
import { IconButton } from "@astryxdesign/core/IconButton";
import { MorphIcon } from "~/components/MorphIcon";
import type {
  ExpandedImageItem,
  ExpandedImagePreview,
} from "./ExpandedImagePreview";
import { resolveExternalWebLinkHost } from "./externalLinkContextMenu";
import { useAssetUrlRefresh, useAssetUrlState } from "../../assets/assetUrls";
import { OpenMediaLink } from "../media/OpenMediaLink";
import { MediaActions, type MediaActionSource } from "../media/MediaActions";
import { MediaVideoPlayer } from "../media/MediaVideoPlayer";
import { isContextMenuOpen } from "../../contextMenuFallback";
import {
  SnapShotAccessibilityData,
  SnapShotContentsButton,
  snapShotAccessibilityDetails,
} from "./SnapShotAttachmentDetails";
import { ZoomableImage, type ZoomableImageHandle } from "./ZoomableImage";
import { composerFloatingLayerProps } from "./composerEventScope";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { expandedImageKey } from "./ExpandedImagePreview";

interface ExpandedImageDialogProps {
  preview: ExpandedImagePreview;
  onClose: () => void;
}

const EXPANDED_MEDIA_STATE_CLASS_NAME =
  "flex aspect-auto h-48 min-h-0 w-[min(var(--media-width),32rem)] flex-col items-center justify-center gap-3 rounded-xl border border-border bg-background p-6 text-center text-sm text-foreground shadow-[var(--shadow-high)]";

function ExpandedMediaFailure({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className={EXPANDED_MEDIA_STATE_CLASS_NAME}>
      {children}
    </div>
  );
}

function ExpandedVideo({ item }: { readonly item: ExpandedImageItem }) {
  const asset = item.actionsSource?.asset;
  const assetUrl = useAssetUrlState(asset?.resource ?? null);
  const refreshAssetUrl = useAssetUrlRefresh(asset?.resource ?? null);
  const src = asset
    ? assetUrl._tag === "Success"
      ? assetUrl.url + (item.srcFragment ?? "")
      : null
    : item.src;
  return (
    <MediaVideoPlayer
      src={src}
      label={item.name}
      sourceFailed={assetUrl._tag === "Failure"}
      originalUrl={item.originalUrl}
      preload="metadata"
      autoPlay={item.autoPlay ?? true}
      className="block max-h-[var(--media-height)] max-w-[var(--media-width)] text-center"
      videoClassName="aspect-auto max-h-[var(--media-height)] w-auto max-w-[var(--media-width)] rounded-xl border border-border shadow-[var(--shadow-high)]"
      stateClassName={EXPANDED_MEDIA_STATE_CLASS_NAME}
      onRetry={asset ? refreshAssetUrl : undefined}
    />
  );
}

export const ExpandedImageDialog = memo(function ExpandedImageDialog({
  preview,
  onClose,
}: ExpandedImageDialogProps) {
  const [imageOffset, setImageOffset] = useState(0);
  const [failedImageSrc, setFailedImageSrc] = useState<string | null>(null);
  const [accessibilityDetailsSrc, setAccessibilityDetailsSrc] = useState<
    string | null
  >(null);
  const zoomableImageRef = useRef<ZoomableImageHandle>(null);
  // JavaScript `%` keeps the sign of the dividend, and a negative index blanks the dialog.
  const imageCount = preview.images.length;
  const index =
    imageCount > 0
      ? (((preview.index + imageOffset) % imageCount) + imageCount) % imageCount
      : 0;
  const item = preview.images[index];
  const source: MediaActionSource = item?.actionsSource ?? {
    kind: item?.type === "video" ? "video" : "image",
    name: item?.name ?? "Media",
    src: item?.src ?? null,
  };
  const openFile = source.onOpenFile;
  const actionsSource: MediaActionSource = openFile
    ? {
        ...source,
        onOpenFile: () => {
          openFile();
          onClose();
        },
      }
    : source;

  const navigateImage = (direction: -1 | 1) => {
    setImageOffset((current) => current + direction);
  };

  // The element that opened the preview gets focus back on close. Without
  // this a close button click leaves focus on the unmounted dialog, and the
  // composer that owned the opener reads that as a blur and rests.
  const openerRef = useRef<Element | null>(null);
  useEffect(() => {
    openerRef.current = document.activeElement;
    return () => {
      const opener = openerRef.current;
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (
      event.defaultPrevented ||
      isContextMenuOpen() ||
      event.target instanceof HTMLVideoElement
    )
      return;
    if (zoomableImageRef.current?.pan(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (preview.images.length <= 1) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      navigateImage(-1);
      return;
    }
    if (event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    navigateImage(1);
  };

  useEffect(() => {
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || isContextMenuOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onEscape, { capture: true });
    return () =>
      window.removeEventListener("keydown", onEscape, { capture: true });
  }, [onClose]);

  if (!item) return null;
  const mediaLabel = item.type === "video" ? "video" : "image";
  const openOriginalLink =
    item.originalUrl &&
    resolveExternalWebLinkHost(item.originalUrl) !== null ? (
      <OpenMediaLink originalUrl={item.originalUrl} />
    ) : null;
  const accessibilityDetails = item.source
    ? snapShotAccessibilityDetails(item.source)
    : undefined;
  const showingAccessibilityDetails =
    Boolean(accessibilityDetails) && accessibilityDetailsSrc === item.src;
  const contentsLabel = showingAccessibilityDetails
    ? "Show screenshot"
    : accessibilityDetails?.format === "json"
      ? "Show accessibility JSON"
      : "Show extracted text";

  return (
    <Dialog
      {...composerFloatingLayerProps}
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      width="92vw"
      maxHeight="92vh"
      padding={0}
      aria-label={`Expanded ${mediaLabel} preview`}
      className="expanded-media-dialog h-[92vh] overflow-visible border-0 bg-transparent shadow-none [--media-width:92vw] [--media-height:min(calc(100vh*0.86),calc(100vh-160px))] sm:[--media-width:calc(92vw-96px)]"
      onKeyDown={onKeyDown}
    >
      <div
        className="relative flex size-full items-center justify-center"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <IconButton
          label={`Close ${mediaLabel} preview`}
          icon={<XIcon className="size-4" />}
          variant="secondary"
          size="sm"
          className="absolute end-0 top-0 z-20"
          onClick={onClose}
          data-autofocus
        />
        {preview.images.length > 1 && (
          <IconButton
            label="Previous media"
            icon={<ChevronLeftIcon className="size-5" />}
            variant="secondary"
            className="absolute start-0 bottom-0 z-20 sm:top-1/2 sm:bottom-auto sm:-translate-y-1/2"
            onClick={() => navigateImage(-1)}
          />
        )}
        <MediaActions source={actionsSource}>
          <div className="relative isolate z-10 flex max-h-full max-w-[var(--media-width)] flex-col items-center">
            {item.type === "video" ? (
              <ExpandedVideo key={index} item={item} />
            ) : showingAccessibilityDetails ? (
              accessibilityDetails ? (
                <SnapShotAccessibilityData
                  details={accessibilityDetails}
                  className="h-[min(var(--media-height),40rem)] w-[min(var(--media-width),42rem)] transition-opacity duration-140 ease-out starting:opacity-0 rounded-xl border border-border bg-background p-4 text-xs leading-5 shadow-[var(--shadow-high)] motion-reduce:transition-none"
                />
              ) : null
            ) : item.src === null || failedImageSrc === item.src ? (
              <ExpandedMediaFailure>
                <p>
                  {openOriginalLink
                    ? "This image could not be loaded."
                    : "Image unavailable. The file may have been moved or deleted."}
                </p>
                {openOriginalLink}
              </ExpandedMediaFailure>
            ) : (
              <ZoomableImage
                ref={zoomableImageRef}
                key={`${index}:${item.src}`}
                src={item.src}
                name={item.name}
                mimeType={item.mimeType}
                onError={() => setFailedImageSrc(item.src)}
              />
            )}
            <div className="mt-2 flex max-w-[var(--media-width)] items-center justify-center gap-1.5 text-xs text-[var(--color-on-dark)] max-sm:px-10">
              <span className="truncate" aria-live="polite" aria-atomic="true">
                {item.name}
                {preview.images.length > 1
                  ? ` (${index + 1}/${preview.images.length})`
                  : ""}
              </span>
              {accessibilityDetails && item.source ? (
                <IconButton
                  label={contentsLabel}
                  tooltip={contentsLabel}
                  aria-pressed={showingAccessibilityDetails}
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    setAccessibilityDetailsSrc(
                      showingAccessibilityDetails ? null : item.src,
                    )
                  }
                  icon={
                    <MorphIcon
                      className="size-3.5"
                      aria-hidden="true"
                      icon={
                        showingAccessibilityDetails ? ImageGlyph : TextGlyph
                      }
                    />
                  }
                />
              ) : item.source ? (
                <SnapShotContentsButton source={item.source} side="top" />
              ) : null}
            </div>
          </div>
        </MediaActions>
        {preview.images.length > 1 && (
          <IconButton
            label="Next media"
            icon={<ChevronRightIcon className="size-5" />}
            variant="secondary"
            className="absolute end-0 bottom-0 z-20 sm:top-1/2 sm:bottom-auto sm:-translate-y-1/2"
            onClick={() => navigateImage(1)}
          />
        )}
      </div>
    </Dialog>
  );
});

/**
 * The chat view's open media preview. It lives outside ChatView so opening or
 * closing it renders only the dialog host, not the whole chat chrome.
 */
const expandedImagePreviewAtom = Atom.make<{
  readonly threadKey: string;
  readonly preview: ExpandedImagePreview;
} | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("chat:expanded-image-preview"),
);

export function openExpandedImagePreview(
  threadKey: string,
  preview: ExpandedImagePreview,
): void {
  appAtomRegistry.set(expandedImagePreviewAtom, { threadKey, preview });
}

function closeExpandedImagePreview(): void {
  appAtomRegistry.set(expandedImagePreviewAtom, null);
}

function closeExpandedImagePreviewFor(threadKey: string): void {
  if (appAtomRegistry.get(expandedImagePreviewAtom)?.threadKey === threadKey) {
    closeExpandedImagePreview();
  }
}

export function ExpandedImageDialogHost({
  threadKey,
}: {
  readonly threadKey: string;
}) {
  const state = useAtomValue(expandedImagePreviewAtom);
  const preview = state?.threadKey === threadKey ? state.preview : null;
  const item = preview?.images[preview.index];
  const ownedSrc = item?.ownsSrc === true ? item.src : null;
  useEffect(() => {
    if (ownedSrc === null) return;
    return () => URL.revokeObjectURL(ownedSrc);
  }, [ownedSrc]);
  // Leaving the thread (or the chat view) drops its preview.
  useEffect(() => () => closeExpandedImagePreviewFor(threadKey), [threadKey]);
  if (preview === null) return null;
  return (
    <ExpandedImageDialog
      key={expandedImageKey(preview)}
      preview={preview}
      onClose={closeExpandedImagePreview}
    />
  );
}
