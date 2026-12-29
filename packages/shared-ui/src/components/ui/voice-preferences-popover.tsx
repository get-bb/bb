import type { ComponentProps } from "react";
import { Button } from "./button.js";
import { Icon } from "./icon.js";
import { PopoverContent } from "./popover.js";

export function VoicePreferencesPopoverContent({
  onClose,
  warning = null,
  children,
  ...props
}: ComponentProps<typeof PopoverContent> & {
  onClose: () => void;
  warning?: string | null;
}) {
  return (
    <PopoverContent
      aria-label="Voice preferences"
      mobileTitle="Voice preferences"
      sideOffset={8}
      className="w-80 rounded-xl p-4 shadow-lg"
      {...props}
    >
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Microphone</h2>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Close voice preferences"
            onClick={onClose}
          >
            <Icon name="X" className="size-4" />
          </Button>
        </div>
        {warning ? (
          <p role="status" className="text-sm text-destructive">
            {warning}
          </p>
        ) : null}
        {children}
      </div>
    </PopoverContent>
  );
}
