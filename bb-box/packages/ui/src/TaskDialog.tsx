/**
 * A dialog with a task in it (renaming something, sharing it): a title and a line under it, what
 * it asks, and its buttons at the foot. A form when `onSubmit` is given, so Enter does it. For
 * the question asked before something is undone, `ConfirmDialog`.
 */
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import type { ReactNode } from "react";
import type { DataAttributes } from "./page.tsx";

export function TaskDialog({
  title,
  subtitle,
  width = 460,
  footer,
  onClose,
  onSubmit,
  children,
  ...data
}: {
  readonly title: string;
  readonly subtitle?: ReactNode;
  readonly width?: number;
  /** The buttons, Cancel first and the one that does it last. */
  readonly footer: ReactNode;
  readonly onClose: () => void;
  readonly onSubmit?: () => void;
  readonly children: ReactNode;
} & DataAttributes) {
  const close = (open: boolean) => {
    if (!open) onClose();
  };
  const layout = (
    <Layout
      height="fill"
      padding={4}
      header={
        <DialogHeader
          title={title}
          subtitle={subtitle}
          onOpenChange={close}
          hasDivider={false}
        />
      }
      content={
        <LayoutContent>
          <div className="bbx-task-body">{children}</div>
        </LayoutContent>
      }
      footer={
        <LayoutFooter hasDivider={false}>
          <div className="bbx-task-foot">{footer}</div>
        </LayoutFooter>
      }
    />
  );
  return (
    <Dialog isOpen onOpenChange={close} width={width} purpose="form" {...data}>
      {onSubmit === undefined ? (
        layout
      ) : (
        <form
          className="bbx-task-form"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          {layout}
        </form>
      )}
    </Dialog>
  );
}
