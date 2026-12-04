/**
 * A line to copy (a command to run, an invitation link): read-only, in mono, selected whole when
 * it is focused, with Copy beside it, which says Copied once it has.
 */
import { Button } from "@astryxdesign/core/Button";
import { TextInput } from "@astryxdesign/core/TextInput";
import { CheckIcon, CopyIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useState } from "react";

export function CopyLine({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string;
}) {
  const [copied, setCopied] = useState<string | undefined>(undefined);
  const done = copied === value;
  return (
    <div className="bbx-copy">
      <TextInput
        label={label}
        isLabelHidden
        isReadOnly
        size="sm"
        value={value}
        onFocus={(event) => (event.currentTarget as HTMLInputElement).select()}
      />
      <Button
        size="sm"
        // Not named after the line: a search for the line's field by its label would find it too.
        label="Copy"
        icon={
          <HugeiconsIcon
            icon={done ? CheckIcon : CopyIcon}
            size={16}
            aria-hidden
          />
        }
        onClick={() =>
          void navigator.clipboard?.writeText(value).then(
            () => setCopied(value),
            () => setCopied(undefined),
          )
        }
      >
        {done ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}
