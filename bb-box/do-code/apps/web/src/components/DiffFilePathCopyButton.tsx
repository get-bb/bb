import { IconButton } from "@astryxdesign/core/IconButton";
import { CheckIcon, CopyIcon } from "~/lib/icons";
import { showCopiedToast } from "~/toasts";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";

export function DiffFilePathCopyButton({ filePath }: { filePath: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({
    onError: (error) => showCopiedToast(error),
  });

  return (
    <IconButton
      label="Copy file path"
      tooltip={isCopied ? "Copied" : "Copy path"}
      variant="ghost"
      size="sm"
      // Shown while the pointer is over its file (index.css): at rest it crowded the name.
      data-diff-copy-path=""
      icon={
        isCopied ? (
          <CheckIcon className="size-3.5" />
        ) : (
          <CopyIcon className="size-3.5" />
        )
      }
      onClick={(event) => {
        event.stopPropagation();
        copyToClipboard(filePath, undefined);
      }}
    />
  );
}
