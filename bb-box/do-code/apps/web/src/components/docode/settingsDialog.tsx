/**
 * Do Code's own: a task flow of a settings page in a dialog (adding a credential, signing in to
 * a provider, renaming a computer). Astryx's `Dialog` laid out as its own templates lay one out:
 * a `Layout` whose header is the `DialogHeader`, whose content is the fields and whose footer is
 * the actions, so the three share one inset. With `onSubmit` the whole of it is one form, so
 * Enter submits it.
 */
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core/Layout";
import type { ReactNode } from "react";

export function TaskDialog({
  open,
  onOpenChange,
  title,
  subtitle,
  width = 480,
  purpose = "form",
  footer,
  onSubmit,
  children,
  ...rest
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: ReactNode;
  readonly subtitle?: ReactNode;
  readonly width?: number | string;
  readonly purpose?: "form" | "info" | "required";
  /** The actions, Cancel first and the one that does it last. */
  readonly footer?: ReactNode;
  readonly onSubmit?: () => void;
  readonly children?: ReactNode;
} & { readonly [data: `data-${string}`]: string | boolean | undefined }) {
  const layout = (
    <Layout
      height="fill"
      padding={4}
      header={
        <DialogHeader
          title={title}
          subtitle={subtitle}
          onOpenChange={onOpenChange}
          hasDivider={false}
        />
      }
      content={
        children === undefined ? undefined : (
          <LayoutContent>
            <div className="flex min-w-0 flex-col gap-4">{children}</div>
          </LayoutContent>
        )
      }
      footer={
        footer === undefined ? undefined : (
          <LayoutFooter hasDivider={false}>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {footer}
            </div>
          </LayoutFooter>
        )
      }
    />
  );
  return (
    <Dialog
      isOpen={open}
      onOpenChange={onOpenChange}
      width={width}
      purpose={purpose}
      {...rest}
    >
      {onSubmit === undefined ? (
        layout
      ) : (
        <form
          className="contents"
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
