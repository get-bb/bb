import { memo } from "react";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Check, Copy } from "~/lib/iconNodes";
import { MorphIcon } from "~/components/MorphIcon";
import { cn } from "~/lib/utils";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { showCopiedToast } from "~/toasts";
import { LazyTooltip } from "../common/LazyTooltip";

const COPIED_STATE_MS = 1500;

/** Copies text; the button itself shows the copied state (check icon, "Copied" tooltip). */
export const MessageCopyButton = memo(function MessageCopyButton({
  text,
  label = "Copy message",
  icon = Copy,
  extraFlavors,
  className,
}: {
  text: string;
  label?: string;
  icon?: typeof Copy;
  extraFlavors?: Readonly<Record<string, string>>;
  className?: string;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>({
    onError: (error: Error) => showCopiedToast(error),
    timeout: COPIED_STATE_MS,
    ...(extraFlavors ? { extraFlavors } : {}),
  });

  return (
    <LazyTooltip content={isCopied ? "Copied" : label}>
      <IconButton
        label={label}
        variant="ghost"
        size="sm"
        data-copied={isCopied ? "true" : undefined}
        onClick={() => {
          if (!isCopied) copyToClipboard(text);
        }}
        className={className}
        icon={
          <MorphIcon
            className={cn("size-3.5", isCopied && "text-primary")}
            icon={isCopied ? Check : icon}
          />
        }
      />
    </LazyTooltip>
  );
});
