/**
 * A dialog with a task in it (renaming a computer, sharing it): a title and a line under it, what
 * it asks, and its buttons at the foot; a form when `onSubmit` is given. Do Code's (its web app's
 * settingsDialog.tsx), as `@bb-box/ui` has only the question asked before something is undone.
 */
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import type { ReactNode } from "react";

export function TaskDialog({
  title,
  subtitle,
  width = 460,
  footer,
  onClose,
  onSubmit,
  children,
  ...rest
}: {
  readonly title: string;
  readonly subtitle?: ReactNode;
  readonly width?: number;
  /** The actions, Cancel first and the one that does it last. */
  readonly footer: ReactNode;
  readonly onClose: () => void;
  readonly onSubmit?: () => void;
  readonly children: ReactNode;
} & { readonly [data: `data-${string}`]: string }) {
  const close = (open: boolean) => {
    if (!open) onClose();
  };
  const layout = (
    <Layout
      height="fill"
      padding={4}
      header={
        <DialogHeader title={title} subtitle={subtitle} onOpenChange={close} hasDivider={false} />
      }
      content={
        <LayoutContent>
          <div className="mx-dialog-body">{children}</div>
        </LayoutContent>
      }
      footer={
        <LayoutFooter hasDivider={false}>
          <div className="mx-dialog-foot">{footer}</div>
        </LayoutFooter>
      }
    />
  );
  return (
    <Dialog isOpen onOpenChange={close} width={width} purpose="form" {...rest}>
      {onSubmit === undefined ? (
        layout
      ) : (
        <form
          className="mx-dialog-form"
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
