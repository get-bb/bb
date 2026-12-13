import {
  assertPromptAttachmentSize,
  formatAttachmentMegabytes,
  PromptAttachmentSizeError,
} from "@bb/domain";
import { BbHttpError } from "@/lib/sdk";

export { PromptAttachmentSizeError };

export async function uploadWithinPromptAttachmentLimit<T>(
  file: File,
  upload: () => Promise<T>,
): Promise<T> {
  assertPromptAttachmentSize(file.name, file.size);
  try {
    return await upload();
  } catch (error) {
    if (
      error instanceof BbHttpError &&
      error.status === 413 &&
      error.body === null
    ) {
      throw new PromptAttachmentSizeError(
        `${file.name} (${formatAttachmentMegabytes(file.size)}MB) is too large to upload over this connection`,
      );
    }
    throw error;
  }
}
