import {
  isProviderSendTurnSupportedImageMimeType,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "@do-code/shared/types";
import {
  clampFileAttachmentUploadBytes,
  fileAttachmentTooLargeMessage,
} from "~/model/state/attachments";

import type {
  ComposerFileAttachment,
  ComposerImageAttachment,
} from "../../composerDraftStore";
import {
  DO_CODE_IMAGE_SIZE_LIMITS,
  DO_CODE_MAX_IMAGE_BYTES,
} from "../../doCode";
import {
  isHeicImageFile,
  prepareImageForAttachment,
} from "../../lib/imageCompression";
import { randomUUID } from "../../lib/utils";
import { isVideoAttachment } from "../../types";

type ComposerAttachmentFileKind = "image" | "file" | "unsupported-image";

interface FileAttachmentCapabilityState {
  readonly attachmentUploadsCapabilityKnown: boolean;
  readonly maxFileAttachmentBytes: number | null;
}

const IMAGE_MIME_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/**
 * Some sources (drags from other apps, files piped through a shell) hand over a
 * `File` with an empty or generic MIME type.
 */
export function inferImageMimeTypeFromName(name: string): string | null {
  const dotIndex = name.lastIndexOf(".");
  if (dotIndex <= 0) {
    return null;
  }
  return (
    IMAGE_MIME_TYPE_BY_EXTENSION[name.slice(dotIndex + 1).toLowerCase()] ?? null
  );
}

function inferImageMimeTypeForUnknownFile(
  file: Pick<File, "name" | "type">,
): string | null {
  const mimeType = file.type.toLowerCase();
  if (mimeType !== "" && mimeType !== "application/octet-stream") {
    return null;
  }
  return inferImageMimeTypeFromName(file.name);
}

export function normalizeComposerImageFileMimeType(file: File): File {
  const inferredMimeType = inferImageMimeTypeForUnknownFile(file);
  if (!inferredMimeType) {
    return file;
  }
  return new File([file], file.name, {
    type: inferredMimeType,
    lastModified: file.lastModified,
  });
}

export function classifyComposerAttachmentFile(
  file: Pick<File, "name" | "type">,
): ComposerAttachmentFileKind {
  if (isHeicImageFile(file)) {
    return "image";
  }
  if (inferImageMimeTypeForUnknownFile(file)) {
    return "image";
  }
  if (!file.type.toLowerCase().startsWith("image/")) {
    return "file";
  }
  return isProviderSendTurnSupportedImageMimeType(file.type)
    ? "image"
    : "unsupported-image";
}

export function isPreviewableComposerVideo(
  file: ComposerFileAttachment,
): boolean {
  return (
    isVideoAttachment(file) &&
    (file.file !== null || file.uploadedAttachmentId !== undefined)
  );
}

export function composerOtherFilesForPresentation(
  files: ReadonlyArray<ComposerFileAttachment>,
  inlineFileIds: ReadonlySet<string>,
): ComposerFileAttachment[] {
  return files.filter(
    (file) => !isPreviewableComposerVideo(file) && !inlineFileIds.has(file.id),
  );
}

export function fileAttachmentStagingLimit(
  input: FileAttachmentCapabilityState,
): number | null {
  if (!input.attachmentUploadsCapabilityKnown) {
    return PROVIDER_SEND_TURN_MAX_FILE_BYTES;
  }
  if (input.maxFileAttachmentBytes === null) {
    return null;
  }
  return clampFileAttachmentUploadBytes(input.maxFileAttachmentBytes);
}

export function fileAttachmentCapabilityBlockReason(
  input: FileAttachmentCapabilityState & {
    readonly files: ReadonlyArray<{
      readonly name: string;
      readonly sizeBytes: number;
    }>;
  },
): string | null {
  if (input.files.length === 0) {
    return null;
  }
  if (!input.attachmentUploadsCapabilityKnown) {
    return "Waiting for the server before file attachments can send";
  }
  const maxFileAttachmentBytes = fileAttachmentStagingLimit(input);
  if (maxFileAttachmentBytes === null) {
    return "This server does not accept file attachments right now. Remove the files to send.";
  }
  const oversizedFile = input.files.find(
    (file) => file.sizeBytes > maxFileAttachmentBytes,
  );
  if (oversizedFile) {
    return fileAttachmentTooLargeMessage(
      oversizedFile.name,
      maxFileAttachmentBytes,
    );
  }
  return null;
}

/**
 * When `capabilities.attachmentUploads` flips off (reconnect, version skew),
 * tear down only uploads that have not been persisted onto a draft file.
 * Once `uploadedAttachmentId` is stamped, the draft references that server
 * copy after reload even if its local `File` is still available in memory.
 */
export function attachmentsToReleaseOnUploadCapabilityLoss(
  attachments: ReadonlyArray<ComposerImageAttachment | ComposerFileAttachment>,
): Array<ComposerImageAttachment | ComposerFileAttachment> {
  return attachments.filter(
    (attachment) =>
      !(
        attachment.type === "file" &&
        attachment.uploadedAttachmentId !== undefined
      ),
  );
}

export function shouldHandleComposerAttachmentPaste(input: {
  readonly files: ReadonlyArray<File>;
  readonly plainText: string;
}): boolean {
  if (
    input.files.some((file) => {
      const classification = classifyComposerAttachmentFile(file);
      return (
        classification === "image" || classification === "unsupported-image"
      );
    })
  ) {
    return true;
  }

  if (input.plainText.length > 0) {
    return false;
  }

  return input.files.some(
    (file) => classifyComposerAttachmentFile(file) === "file",
  );
}

/**
 * do-code: a picture a person attached, made ready to send: scaled and compressed to what one
 * message may carry and what the model is shown, with a preview URL its owner revokes.
 */
export async function composerImageFromFile(
  file: File,
): Promise<
  { ok: true; image: ComposerImageAttachment } | { ok: false; error: string }
> {
  const compressed = await prepareImageForAttachment(
    file,
    DO_CODE_MAX_IMAGE_BYTES, // do-code: what one message may carry
    DO_CODE_IMAGE_SIZE_LIMITS, // do-code: what the model is shown
  );
  if (!compressed.ok) {
    return {
      ok: false,
      error:
        compressed.reason === "unreadable"
          ? `'${file.name}' could not be read as an image.`
          : `'${file.name}' is too large to attach, even after compression.`,
    };
  }
  const attachmentFile = compressed.file;
  return {
    ok: true,
    image: {
      type: "image",
      id: randomUUID(),
      name: attachmentFile.name || "image",
      mimeType: attachmentFile.type,
      sizeBytes: attachmentFile.size,
      previewUrl: URL.createObjectURL(attachmentFile),
      file: attachmentFile,
    },
  };
}
