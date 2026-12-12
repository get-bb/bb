import { VideoThumbnail } from "@/components/ui/video-thumbnail";
import { useEffect, useState, type ReactElement } from "react";
import {
  experimental_ImageLightbox as ImageLightbox,
  experimental_useComposerRenderer as useComposerRenderer,
  type ComposerAttachment,
  type ExperimentalComposerPendingUpload as PendingAttachmentUpload,
  type ExperimentalComposerRendererApi,
} from "@get-bb/plugin-sdk/app";
import {
  isImageAttachment,
  isVideoAttachment,
  wrappedIndex,
} from "./attachments";
import { ActivityMotion } from "@/components/ui/activity-motion";
import { Icon } from "@/components/ui/icon";

function resolveAttachmentPreviewSrc(
  renderer: ExperimentalComposerRendererApi,
  path: string,
  attachmentProjectId: string | undefined,
): string {
  return renderer.attachmentSrc(path, attachmentProjectId);
}

const FILE_ATTACHMENT_PILL_CLASS =
  "inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-surface-recessed px-2 py-0.5 text-xs text-muted-foreground";

interface AttachmentPreviewProps {
  attachments: readonly ComposerAttachment[];
  pendingUploads?: readonly PendingAttachmentUpload[];
  compact?: boolean;
  attachmentProjectId?: string;
  expandedImagePath: string | null;
  onExpandedImagePathChange: (path: string | null) => void;
  onRemoveAttachment?: (path: string) => void;
}

function isImageUpload(upload: PendingAttachmentUpload): boolean {
  return (
    upload.file.type.startsWith("image/") ||
    isVideoAttachment({ path: upload.file.name, mimeType: upload.file.type })
  );
}

function ImageUploadPreview({ file }: { file: File }) {
  const [previewUrl, setPreviewUrl] = useState<string>();
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <div
      role="status"
      aria-label={`Uploading ${file.name}`}
      className="relative shrink-0 overflow-hidden rounded-md border border-border bg-surface-recessed"
    >
      <span className="block h-16 w-24">
        {previewUrl ? (
          isVideoAttachment({ path: file.name, mimeType: file.type }) ? (
            <VideoThumbnail src={previewUrl} className="opacity-50" />
          ) : (
            <img
              src={previewUrl}
              alt=""
              className="size-full object-cover opacity-50"
            />
          )
        ) : null}
      </span>
      <span className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-1 bg-background/90 py-1 text-xs text-foreground">
        <ActivityMotion motion="spin" icon="Loading" iconClassName="size-3" />
        Uploading
      </span>
    </div>
  );
}

function FileAttachmentName({ name, path }: { name: string; path: string }) {
  const resolveMentionLink = useComposerRenderer().input.resolveMentionLink;
  const open = resolveMentionLink({ kind: "attachment", path, label: name });
  if (!open) {
    return <span className="truncate">{name}</span>;
  }
  return (
    <button
      type="button"
      onMouseDown={(event) => event.preventDefault()}
      onClick={open}
      className="truncate hover:underline focus-visible:outline-none focus-visible:underline"
    >
      {name}
    </button>
  );
}

function FileUploadPreview({ file }: { file: File }) {
  return (
    <span
      role="status"
      aria-label={`Uploading ${file.name}`}
      className={FILE_ATTACHMENT_PILL_CLASS}
    >
      <span className="truncate">{file.name}</span>
      <span className="inline-flex size-4 shrink-0 items-center justify-center">
        <ActivityMotion motion="spin" icon="Loading" iconClassName="size-3" />
      </span>
    </span>
  );
}

function previewRow(
  attachments: readonly ComposerAttachment[],
  uploads: readonly PendingAttachmentUpload[],
  Upload: (props: { file: File }) => ReactElement,
) {
  return (
    render: (attachment: ComposerAttachment, index: number) => ReactElement,
  ) => {
    const items = attachments.map(render);
    for (const upload of [...uploads].reverse()) {
      const index = attachments.findIndex((item) =>
        upload.followingPaths?.includes(item.path),
      );
      items.splice(
        index < 0 ? attachments.length : index,
        0,
        <Upload key={upload.id} file={upload.file} />,
      );
    }
    return items;
  };
}

export function AttachmentPreview({
  attachments,
  pendingUploads = [],
  compact = false,
  attachmentProjectId,
  expandedImagePath,
  onExpandedImagePathChange,
  onRemoveAttachment,
}: AttachmentPreviewProps) {
  const renderer = useComposerRenderer();
  const imageAttachments = attachments.filter(
    (attachment) =>
      isImageAttachment(attachment) || isVideoAttachment(attachment),
  );
  const nonImageAttachments = attachments.filter(
    (attachment) =>
      !isImageAttachment(attachment) && !isVideoAttachment(attachment),
  );
  const imageUploads = pendingUploads.filter(isImageUpload);
  const fileUploads = pendingUploads.filter((upload) => !isImageUpload(upload));
  const renderImages = previewRow(
    imageAttachments,
    imageUploads,
    ImageUploadPreview,
  );
  const renderFiles = previewRow(
    nonImageAttachments,
    fileUploads,
    FileUploadPreview,
  );
  const attachmentImageItems = imageAttachments.map((attachment) => ({
    mediaType: isVideoAttachment(attachment)
      ? ("video" as const)
      : ("image" as const),
    alt: attachment.name,
    src: resolveAttachmentPreviewSrc(
      renderer,
      attachment.path,
      attachment.sourceProjectId ?? attachmentProjectId,
    ),
  }));
  const hasMultipleAttachmentImages = imageAttachments.length > 1;
  const expandedImageIndex = imageAttachments.findIndex(
    (item) => item.path === expandedImagePath,
  );
  const currentAttachmentImage = attachmentImageItems[expandedImageIndex];

  useEffect(() => {
    if (expandedImagePath !== null && expandedImageIndex < 0)
      onExpandedImagePathChange(null);
  }, [expandedImagePath, expandedImageIndex, onExpandedImagePathChange]);

  function stepImage(direction: "previous" | "next") {
    if (expandedImageIndex < 0 || !hasMultipleAttachmentImages) return;
    const index = wrappedIndex({
      currentIndex: expandedImageIndex,
      direction,
      itemCount: imageAttachments.length,
    });
    onExpandedImagePathChange(imageAttachments[index]!.path);
  }

  const attachmentCount = attachments.length;
  const uploadingCount = pendingUploads.length;
  if (attachmentCount + uploadingCount === 0) {
    return null;
  }

  return (
    <>
      {compact ? (
        <span
          data-promptbox-attachments=""
          role={uploadingCount > 0 ? "status" : "img"}
          aria-label={[
            attachmentCount > 0
              ? `${attachmentCount} ${attachmentCount === 1 ? "attachment" : "attachments"}`
              : null,
            uploadingCount > 0 ? `${uploadingCount} uploading` : null,
          ]
            .filter(Boolean)
            .join(", ")}
          className="ml-3 inline-flex h-7 shrink-0 items-center gap-0.5 rounded-md bg-surface-recessed px-1.5 text-xs text-muted-foreground"
        >
          <Icon name="Paperclip" className="size-3.5" />
          <span aria-hidden="true">{attachmentCount + uploadingCount}</span>
          {uploadingCount > 0 ? (
            <ActivityMotion
              motion="spin"
              icon="Loading"
              iconClassName="size-3.5"
            />
          ) : null}
        </span>
      ) : (
        <div className="mx-3 mb-1 mt-1">
          {imageAttachments.length > 0 || imageUploads.length > 0 ? (
            <div className="mb-1.5 flex flex-wrap gap-2">
              {renderImages((attachment, index) => (
                <div key={attachment.path} className="relative">
                  <button
                    type="button"
                    className="block cursor-zoom-in overflow-hidden rounded-md border border-border bg-surface-recessed"
                    onClick={() => onExpandedImagePathChange(attachment.path)}
                    aria-label={attachment.name}
                  >
                    {isVideoAttachment(attachment) ? (
                      <VideoThumbnail src={attachmentImageItems[index]!.src} />
                    ) : (
                      <img
                        src={attachmentImageItems[index]?.src}
                        alt={attachment.name}
                        className="h-16 w-24 object-cover"
                        loading="lazy"
                        decoding="async"
                      />
                    )}
                  </button>
                  {onRemoveAttachment ? (
                    <button
                      type="button"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={(event) => {
                        event.currentTarget.blur();
                        onRemoveAttachment(attachment.path);
                      }}
                      className="group/attachment-remove-image absolute right-1 top-1 z-10 inline-flex size-4 items-center justify-center rounded-full text-white focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:-right-1 max-md:pointer-coarse:-top-1 max-md:pointer-coarse:size-7"
                      aria-label={`Remove ${attachment.name}`}
                    >
                      <span className="inline-flex size-4 items-center justify-center rounded-full bg-black/55 transition-colors group-hover/attachment-remove-image:bg-black/70">
                        <Icon name="X" className="size-3" />
                      </span>
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}

          {nonImageAttachments.length > 0 || fileUploads.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {renderFiles((attachment) => (
                <span
                  key={attachment.path}
                  className={FILE_ATTACHMENT_PILL_CLASS}
                >
                  <FileAttachmentName
                    name={attachment.name}
                    path={attachment.path}
                  />
                  {onRemoveAttachment ? (
                    <span className="relative size-4 shrink-0">
                      <button
                        type="button"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={(event) => {
                          event.currentTarget.blur();
                          onRemoveAttachment(attachment.path);
                        }}
                        className="group/attachment-remove-file absolute left-1/2 top-1/2 inline-flex size-4 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:size-7"
                        aria-label={`Remove ${attachment.name}`}
                      >
                        <span className="inline-flex size-4 items-center justify-center rounded transition-colors group-hover/attachment-remove-file:bg-state-hover">
                          <Icon name="X" className="size-3" />
                        </span>
                      </button>
                    </span>
                  ) : null}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      )}

      <ImageLightbox
        imageSrc={currentAttachmentImage?.src ?? null}
        imageAlt={currentAttachmentImage?.alt ?? "Attached image"}
        title="Attached media preview"
        mediaType={currentAttachmentImage?.mediaType}
        hasMultipleImages={hasMultipleAttachmentImages}
        onPrevious={() => stepImage("previous")}
        onNext={() => stepImage("next")}
        onClose={() => onExpandedImagePathChange(null)}
      />
    </>
  );
}
