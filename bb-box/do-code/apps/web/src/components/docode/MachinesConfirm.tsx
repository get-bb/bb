/**
 * Do Code's own: the question asked before a machine is deleted or a computer removed, and
 * the small marks a machine's row carries. Shared by the Computers and Machines pages.
 */
import { Badge } from "@astryxdesign/core/Badge";
import { ListItem } from "@astryxdesign/core/List";
import type { ReactNode } from "react";

import { SettingsList } from "./DoCodeSettingsPage";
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

/** "Online" or "Offline" for a machine whose daemon dials in; nothing for one that has none. */
export function MachinesStatus({
  online,
  on,
  off,
}: {
  readonly online: boolean | undefined;
  readonly on: string;
  readonly off: string;
}) {
  if (online === undefined) return null;
  return (
    <Mark variant={online ? "success" : "neutral"} data-machine-status={online ? "on" : "off"}>
      {online ? on : off}
    </Mark>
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

/** The list of machines inside a `SettingsSection`. */
export function MachinesList({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return <SettingsList aria-label={label}>{children}</SettingsList>;
}

/** One machine in a `MachinesList`: what it is on the left, its controls on the right. */
export function MachinesListRow({
  name,
  marks,
  lines,
  controls,
}: {
  readonly name: string;
  readonly marks?: ReactNode;
  readonly lines: ReadonlyArray<ReactNode>;
  readonly controls?: ReactNode;
}) {
  return (
    <ListItem
      data-machine-row={name}
      align="start"
      label={
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="truncate font-medium">{name}</span>
          {marks}
        </span>
      }
      description={
        <span className="flex flex-col gap-0.5">
          {lines.map((line, index) =>
            line === null || line === undefined || line === false ? null : (
              // The lines of one row never reorder, so their place is their key.
              <span key={index}>{line}</span>
            ),
          )}
        </span>
      }
      endContent={
        controls ? (
          <span className="flex shrink-0 flex-wrap items-center gap-2">{controls}</span>
        ) : null
      }
    />
  );
}
