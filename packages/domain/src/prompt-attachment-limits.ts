export const PROMPT_ATTACHMENT_MAX_BYTES = 35 * 1024 * 1024;

export class PromptAttachmentSizeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PromptAttachmentSizeError";
  }
}

export function formatAttachmentMegabytes(bytes: number): string {
  return String(Math.ceil((bytes / (1024 * 1024)) * 10) / 10);
}

export function assertPromptAttachmentSize(
  filename: string,
  sizeBytes: number,
): void {
  if (sizeBytes > PROMPT_ATTACHMENT_MAX_BYTES) {
    throw new PromptAttachmentSizeError(
      `${filename} is ${formatAttachmentMegabytes(sizeBytes)}MB, over the ${formatAttachmentMegabytes(
        PROMPT_ATTACHMENT_MAX_BYTES,
      )}MB attachment limit`,
    );
  }
}
