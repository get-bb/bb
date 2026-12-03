import { IconButton } from "@astryxdesign/core/IconButton";
import { Check, Copy } from "~/lib/iconNodes";

import { MorphIcon } from "~/components/MorphIcon";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { LazyTooltip } from "./common/LazyTooltip";

export function CommandBlock({
  command,
  className,
  prominent = false,
}: {
  readonly command: string;
  readonly className?: string;
  readonly prominent?: boolean;
}) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1500,
    target: "command",
  });
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-3 rounded-lg border border-border bg-muted font-mono",
        prominent ? "px-4 py-3 text-base" : "py-1.5 ps-3 pe-1.5 text-sm",
        className,
      )}
    >
      <span className="min-w-0 truncate">
        <span className="mr-2 text-muted-foreground">$</span>
        {command}
      </span>
      <LazyTooltip content={isCopied ? "Copied" : "Copy command"}>
        <IconButton
          label="Copy command"
          variant="ghost"
          size="sm"
          onClick={() => copyToClipboard(command, undefined)}
          icon={<MorphIcon className="size-3.5" icon={isCopied ? Check : Copy} />}
        />
      </LazyTooltip>
    </div>
  );
}
