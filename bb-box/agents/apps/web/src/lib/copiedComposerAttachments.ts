// Keep the latest copy's files alive after source removal, including preview URL revocation.
// Replacing the copy releases the previous files instead of accumulating draft attachments.
let latestCopy: { files: ReadonlyMap<string, File> } | null = null;

export function rememberCopiedComposerAttachments(
  files: ReadonlyMap<string, File>,
): void {
  latestCopy = files.size > 0 ? { files } : null;
}

export function copiedComposerAttachmentFile(
  attachmentId: string,
): File | undefined {
  return latestCopy != null ? latestCopy.files.get(attachmentId) : undefined;
}
