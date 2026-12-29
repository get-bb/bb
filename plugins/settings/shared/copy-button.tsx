import type { ComponentPropsWithoutRef } from "react";
import { toast } from "sonner";
import { CopyIconButton, useCopiedFeedback } from "@bb/shared-ui/copy-button";
import { copyToClipboard } from "@get-bb/plugin/ui";

interface CopyButtonProps extends Omit<
  ComponentPropsWithoutRef<typeof CopyIconButton>,
  "copied" | "onCopy"
> {
  successMessage?: string;
  text: string;
}

export function CopyButton({ successMessage, text, ...rest }: CopyButtonProps) {
  const { copied, markCopied } = useCopiedFeedback();
  const copy = async () => {
    if (!text || copied) return;
    if (!(await copyToClipboard({ text }))) {
      toast.error("Failed to copy");
      return;
    }
    if (successMessage) toast.success(successMessage);
    markCopied();
  };
  return (
    <CopyIconButton {...rest} copied={copied} onCopy={() => void copy()} />
  );
}
