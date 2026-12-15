import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@bb/shared-ui/dropdown-menu";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { copyToClipboardWithToast } from "@/lib/clipboard";

interface MermaidCopyMenuProps {
  backgroundHost?: Element | null;
  canCopyPng: boolean;
  copied: boolean;
  markCopied: () => void;
  onCopyPng: (backgroundHost?: Element | null) => Promise<void>;
  source: string;
}

export function MermaidCopyMenu({
  backgroundHost,
  canCopyPng,
  copied,
  markCopied,
  onCopyPng,
  source,
}: MermaidCopyMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 text-muted-foreground"
          aria-label="Copy"
        >
          <Icon name={copied ? "Check" : "Copy"} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem
          onSelect={() => {
            void copyToClipboardWithToast(source, {
              successMessage: null,
            }).then((ok) => {
              if (ok) markCopied();
            });
          }}
        >
          Copy source
        </DropdownMenuItem>
        {canCopyPng ? (
          <DropdownMenuItem
            onSelect={() => {
              void onCopyPng(backgroundHost);
            }}
          >
            Copy PNG
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
