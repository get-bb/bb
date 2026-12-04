/**
 * Do Code's own: the question asked before a machine is deleted or a computer removed, and
 * the small mark a row carries.
 */
import { Badge } from "@astryxdesign/core/Badge";
import type { ReactNode } from "react";

import { ConfirmDialogFrame } from "./PluginsConfirmDialog";

export function MachinesConfirm({
  open,
  title,
  description,
  confirmLabel,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  readonly open: boolean;
  readonly title: string;
  readonly description: ReactNode;
  readonly confirmLabel: string;
  readonly busy: boolean;
  /** The server's refusal, shown in the question it answered. */
  readonly error: string | null;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}) {
  return (
    <ConfirmDialogFrame
      open={open}
      title={title}
      description={description}
      action={confirmLabel}
      busy={busy}
      error={error}
      onAction={onConfirm}
      onClose={onClose}
    />
  );
}

/**
 * A short mark on a row ("Read-only", "Shared with …"): a `Badge` whose label is its own
 * element, so that it carries no `title` of its own (the row's only `title` is a disabled
 * control's reason).
 */
export function Mark({
  variant,
  children,
  ...rest
}: {
  readonly variant: "neutral" | "info" | "success" | "warning" | "error";
  readonly children: string;
} & { readonly [data: `data-${string}`]: string | undefined }) {
  return <Badge variant={variant} label={<span>{children}</span>} {...rest} />;
}
