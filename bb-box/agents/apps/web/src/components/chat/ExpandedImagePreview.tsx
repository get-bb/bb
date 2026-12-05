import type { SnapShotSource } from "@bb-box/agents-shared/types";
import { imageOfAttachmentId } from "@bb-box/agents-protocol"; // agents

import type { ComposerFileAttachment } from "../../composerDraftStore";
import {
  type ChatFileAttachment,
  type ChatImageAttachment,
  isVideoAttachment,
} from "../../types";
import type {
  AssetResource,
  ScopedThreadRef,
} from "@bb-box/agents-shared/types";
import { videoMimeType } from "@bb-box/agents-shared/video";
import { resolveMediaSource } from "~/model/mediaSource";
import { resolveAssetUrl } from "../../assets/resolveAssetUrl";
import type { PageLink } from "../../state/pages";
import {
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "~/model/state/atomCommand";
import { resolveExternalWebLinkHost } from "./externalLinkContextMenu";
import type { MediaActionSource } from "../media/MediaActions";
import { resolveProtocolRelativeMediaUrl } from "../media/mediaContent";

export interface ExpandedImageItem {
  src: string | null;
  name: string;
  mimeType?: string;
  type?: "video";
  /** The preview created this object URL and must revoke it; other blob URLs belong to the timeline. */
  ownsSrc?: boolean;
  source?: SnapShotSource;
  autoPlay?: boolean;
  originalUrl?: string;
  srcFragment?: string;
  actionsSource?: MediaActionSource;
}

export interface ExpandedImagePreview {
  images: ExpandedImageItem[];
  index: number;
}

export function wrapExpandedImageIndex(
  index: number,
  imageCount: number,
): number {
  return imageCount > 0 ? ((index % imageCount) + imageCount) % imageCount : 0;
}

export async function resolveMarkdownMediaPreview(input: {
  source: string;
  resolvedFilePath?: string | undefined;
  cwd?: string | undefined;
  threadRef?: ScopedThreadRef | undefined;
  httpBaseUrl?: string | undefined;
  onOpenFile?: ((relativePath: string) => void) | undefined;
  createAssetUrl: (input: {
    resource: AssetResource;
  }) => Promise<AtomCommandResult<PageLink, unknown>>;
}): Promise<ExpandedImagePreview | null> {
  const media = resolveMediaSource(input.source, {
    threadId: input.threadRef?.threadId,
    workspaceRoot: input.cwd,
    resolvedFilePath: input.resolvedFilePath,
  });
  if (media === null) return null;
  const { kind, name, reference } = media;
  const relativePath =
    reference?.kind === "file" ? reference.relativePath : undefined;

  let src: string;
  let asset: MediaActionSource["asset"];
  if (media.access === "direct") {
    src = resolveProtocolRelativeMediaUrl(media.uri);
  } else {
    if (
      media.access === "unavailable" ||
      !input.threadRef ||
      !input.httpBaseUrl
    ) {
      throw new Error(
        "Reconnect to this environment and open the media again.",
      );
    }
    asset = { resource: media.resource };
    const result = await input.createAssetUrl({ resource: asset.resource });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    const assetUrl = resolveAssetUrl(input.httpBaseUrl, result.value.url);
    if (assetUrl === null)
      throw new Error("The environment returned an invalid media URL.");
    src = assetUrl + media.srcFragment;
  }
  return {
    images: [
      {
        src,
        name,
        ...(kind === "video" ? { type: "video", autoPlay: false } : {}),
        ...(media.access === "direct" &&
        resolveExternalWebLinkHost(media.uri) !== null
          ? { originalUrl: media.uri }
          : {}),
        ...(media.srcFragment ? { srcFragment: media.srcFragment } : {}),
        actionsSource: {
          kind,
          name,
          src,
          ...(reference ? { reference } : {}),
          ...(asset ? { asset } : {}),
          ...(relativePath && input.onOpenFile
            ? { onOpenFile: () => input.onOpenFile?.(relativePath) }
            : {}),
        },
      },
    ],
    index: 0,
  };
}

export function buildAttachmentVideoAsset(
  attachment: Pick<ChatFileAttachment, "id" | "name" | "mimeType">,
): NonNullable<MediaActionSource["asset"]> {
  return {
    resource: {
      _tag: "attachment" as const,
      attachmentId: attachment.id,
      fileName: attachment.name,
      mimeType: videoMimeType(attachment) ?? attachment.mimeType,
    },
  };
}

export function buildAttachmentVideoPreview(
  attachment: ChatFileAttachment,
): ExpandedImagePreview | null {
  if (!isVideoAttachment(attachment)) return null;
  const src = attachment.previewUrl ?? null;
  const asset =
    attachment.downloadable === false
      ? undefined
      : buildAttachmentVideoAsset(attachment);
  if (src === null && asset === undefined) return null;
  return {
    images: [
      {
        src,
        name: attachment.name,
        type: "video",
        actionsSource: {
          kind: "video",
          name: attachment.name,
          src,
          ...(asset ? { asset } : {}),
        },
      },
    ],
    index: 0,
  };
}

export function expandedImageKey(preview: ExpandedImagePreview): string {
  const item = preview.images[preview.index];
  const asset = item?.actionsSource?.asset;
  return `${item?.src ?? (asset ? JSON.stringify([asset.resource]) : "image")}:${preview.index}`;
}

export function attachVideoThumbnail(
  video: HTMLVideoElement,
  file: File,
): () => void {
  const url = URL.createObjectURL(file);
  video.src = url;
  return () => URL.revokeObjectURL(url);
}

export function buildExpandedImagePreview(
  images: ReadonlyArray<ChatImageAttachment | ComposerFileAttachment>,
  selectedImageId: string,
): ExpandedImagePreview | null {
  const selected = images.find((image) => image.id === selectedImageId);
  if (
    selected?.type === "file" &&
    selected.file &&
    isVideoAttachment(selected)
  ) {
    return {
      images: [
        {
          src: URL.createObjectURL(selected.file),
          name: selected.name,
          type: "video",
          ownsSrc: true,
        },
      ],
      index: 0,
    };
  }
  const previewableImages = images.flatMap((image) =>
    image.type === "image" && image.previewUrl
      ? [
          {
            id: image.id,
            src: image.previewUrl,
            name: image.name,
            mimeType: image.mimeType,
            source: image.source,
          },
        ]
      : [],
  );
  if (previewableImages.length === 0) {
    return null;
  }
  const selectedIndex = previewableImages.findIndex(
    (image) => image.id === selectedImageId,
  );
  if (selectedIndex < 0) {
    return null;
  }
  return {
    images: previewableImages.map((image) => ({
      src: image.src,
      name: image.name,
      mimeType: image.mimeType,
      ...(image.source?.kind === "snap-shot" ? { source: image.source } : {}),
      // agents: a message's picture is named by its attachment, so its menu can ask a link to
      // save it (MediaActions `savesHere`).
      ...(imageOfAttachmentId(image.id) === undefined
        ? {}
        : {
            actionsSource: {
              kind: "image" as const,
              name: image.name,
              src: image.src,
              asset: {
                resource: {
                  _tag: "attachment" as const,
                  attachmentId: image.id,
                },
              },
            },
          }),
    })),
    index: selectedIndex,
  };
}
