import { IconButton } from "@astryxdesign/core/IconButton";
import { ChevronDownIcon, XIcon } from "~/lib/icons";
import {
  cloneElement,
  type ComponentProps,
  type HTMLAttributes,
  type MouseEvent,
  type ReactElement,
  type Ref,
} from "react";

import { cn } from "~/lib/utils";

export type ComposerBannerVariant = "default" | "error" | "info" | "success" | "warning";

/**
 * Renders `props` onto `render` (an element such as `<li />` or `<button type="button" />`)
 * when given, else onto a `<div>`. Class names are joined; the element's own props win
 * otherwise.
 */
function renderAs(
  render: ReactElement<HTMLAttributes<HTMLElement> & { ref?: Ref<HTMLElement> }> | undefined,
  props: HTMLAttributes<HTMLElement> & { ref?: Ref<HTMLElement> },
) {
  if (!render) return <div {...(props as ComponentProps<"div">)} />;
  return cloneElement(render, {
    ...props,
    ...render.props,
    className: cn(props.className, render.props.className),
  });
}

type RenderProps = HTMLAttributes<HTMLElement> & {
  ref?: Ref<HTMLElement>;
  render?: ReactElement<HTMLAttributes<HTMLElement>>;
};

// The banners above the composer are drawers tucked behind its top edge: a solid surface in the
// view's muted tone (or the status tint), with the composer's hairline. The attached drawer runs
// 1rem under the composer card.
const variantSurface: Record<ComposerBannerVariant, string> = {
  default: "border-border bg-(--color-background-muted)",
  info: "border-border bg-(--color-background-muted)",
  success: "border-border bg-(--color-background-muted)",
  warning: "border-(--color-border-warning) bg-(--color-background-muted)",
  error: "border-(--color-border-error) bg-(--color-background-muted)",
};

function Surface({
  placement = "attached",
  variant = "default",
  className,
  ...props
}: ComponentProps<"div"> & {
  placement?: "attached" | "floating";
  variant?: ComposerBannerVariant;
}) {
  return (
    <div
      data-composer-banner-surface={placement}
      data-variant={variant}
      className={cn(
        "relative isolate border text-foreground",
        variantSurface[variant],
        placement === "attached"
          ? // The part tucked under the composer is clipped away, so a drawer drawn over the
            // composer (the typeahead, portaled to <body>) still ends at its top edge.
            "rounded-t-(--composer-banner-radius) border-b-0 [--chat-composer-attachment-overlap:calc(1rem+1px)] [clip-path:inset(0_0_var(--chat-composer-attachment-overlap)_0)]"
          : "rounded-(--composer-banner-radius) shadow-(--shadow-med) [--chat-composer-attachment-overlap:0px]",
        "[--composer-banner-radius:var(--radius-container)]",
        className,
      )}
      {...props}
    />
  );
}

function Peek({
  className,
  variant = "default",
  ...props
}: ComponentProps<"button"> & { variant?: ComposerBannerVariant }) {
  return (
    <button
      type="button"
      data-slot="composer-banner-peek"
      className={cn(
        // Narrower than the front drawer, so it reads as the edge of a second one behind it.
        "absolute inset-x-0 bottom-0 z-0 mx-auto h-2.5 w-[calc(100%-2.5rem)] cursor-pointer rounded-t-(--radius-container) border border-b-0",
        variantSurface[variant],
        "transition-opacity duration-150 ease-out focus-visible:outline-2 focus-visible:outline-ring",
        className,
      )}
      {...props}
    />
  );
}

function Attachment({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="composer-banner-attachment"
      className={cn(
        "mx-auto -mb-[calc(1rem+1px)] w-[calc(100%-2*var(--chat-composer-drawer-inset))]",
        // A status banner is a card of its own: full width, a step above the composer.
        "has-data-[composer-banner-kind=card]:mb-2! has-data-[composer-banner-kind=card]:w-full",
        // Drawers stacked on one another share an edge: the lower one drops its top corners.
        "[&+[data-slot=composer-banner-attachment]_[data-composer-banner-surface=attached]]:rounded-none [&+[data-slot=composer-banner-attachment]_[data-composer-banner-surface=attached]]:border-t-0",
        className,
      )}
      {...props}
    />
  );
}

function Dock({ className, ...props }: ComponentProps<"div">) {
  return (
    <Attachment
      className={cn(
        // Hidden while it holds no notice: neither a drawer under the composer nor a status card.
        "flex items-end gap-1 [&:not(:has([data-composer-banner-surface=attached],[data-composer-banner-kind=card]))]:hidden",
        className,
      )}
      {...props}
    />
  );
}

function Column({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-1 flex-col empty:hidden",
        "[&>[data-slot=composer-banner-attachment]]:w-full [&>[data-slot=composer-banner-attachment]:last-child]:mb-0",
        className,
      )}
      {...props}
    />
  );
}

function Root({
  className,
  density = "default",
  placement = "attached",
  variant = "default",
  width = "fill",
  ...props
}: ComponentProps<"div"> & {
  density?: "default" | "comfortable" | "spacious";
  placement?: "attached" | "floating";
  variant?: ComposerBannerVariant;
  width?: "fill" | "content";
}) {
  return (
    <Surface
      className={cn(
        "min-w-0 px-1 py-(--composer-banner-padding-block) after:block after:h-(--chat-composer-attachment-overlap) text-xs/4 [--composer-banner-icon-column:--spacing(7)] [--composer-banner-padding-block:--spacing(1)] sm:[--composer-banner-icon-column:--spacing(6)]",
        density === "comfortable" && "[--composer-banner-padding-block:--spacing(1.25)]",
        density === "spacious" && "px-3 [--composer-banner-padding-block:--spacing(3)]",
        width === "content" ? "w-fit max-w-full flex-none" : "@container",
        className,
      )}
      data-slot="composer-banner"
      placement={placement}
      data-composer-banner-width={width}
      variant={variant}
      {...props}
    />
  );
}

function Row({
  className,
  render,
  layout = "inline",
  ...props
}: RenderProps & {
  layout?: "inline" | "wrap-actions" | "approval";
}) {
  const rowProps = {
    className: cn(
      "group/banner-row grid min-h-(--composer-banner-icon-column) w-full min-w-0 grid-cols-[var(--composer-banner-icon-column)_minmax(0,1fr)_auto] items-center gap-x-1 text-start",
      "not-has-[>[data-slot=composer-banner-actions]]:grid-cols-[var(--composer-banner-icon-column)_minmax(0,1fr)]",
      "[&:is(button)]:cursor-pointer [&:is(button)]:rounded-md [&:is(button)]:focus-visible:outline-2 [&:is(button)]:focus-visible:-outline-offset-2 [&:is(button)]:focus-visible:outline-ring",
      layout === "wrap-actions" &&
        "flex flex-wrap *:data-[slot=composer-banner-content]:max-w-[calc(100%-var(--composer-banner-icon-column)-var(--spacing))] *:data-[slot=composer-banner-content]:grow",
      layout === "approval" && "items-start gap-x-2 gap-y-3",
      className,
    ),
    "data-composer-banner-row": "true",
    "data-composer-banner-layout": layout,
  };
  return renderAs(render, { ...props, ...rowProps, className: cn(rowProps.className) });
}

function Icon({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      aria-hidden
      data-slot="composer-banner-icon"
      className={cn(
        "col-start-1 row-start-1 flex w-(--composer-banner-icon-column) min-w-0 flex-none items-center justify-center text-muted-foreground [&>svg]:size-3.5",
        "group-data-[composer-banner-layout=approval]/banner-row:pt-0.5 group-data-[composer-banner-layout=approval]/banner-row:text-(--color-icon-warning) group-data-[composer-banner-layout=approval]/banner-row:[&>svg]:size-4",
        className,
      )}
      {...props}
    />
  );
}

function Content({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      data-slot="composer-banner-content"
      className={cn(
        "col-start-2 row-start-1 flex min-w-0 items-center gap-1 *:data-[slot=composer-banner-separator]:mx-0",
        "@max-[560px]:group-data-[composer-banner-layout=approval]/banner-row:col-end-4",
        "group-not-has-[>[data-slot=composer-banner-icon]]/banner-row:col-[1/3] group-not-has-[>[data-slot=composer-banner-icon]]/banner-row:ps-2 sm:group-not-has-[>[data-slot=composer-banner-icon]]/banner-row:ps-1.5",
        "group-not-has-[>[data-slot=composer-banner-icon],>[data-slot=composer-banner-actions]]/banner-row:pe-2 sm:group-not-has-[>[data-slot=composer-banner-icon],>[data-slot=composer-banner-actions]]/banner-row:pe-1.5",
        className,
      )}
      {...props}
    />
  );
}

function Separator() {
  return (
    <span
      aria-hidden
      data-slot="composer-banner-separator"
      className="mx-1 inline-block flex-none text-muted-foreground"
    >
      ·
    </span>
  );
}

function Actions({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      data-slot="composer-banner-actions"
      className={cn(
        "col-start-3 row-start-1 flex flex-wrap items-center justify-end gap-1",
        "group-data-[composer-banner-layout=approval]/banner-row:self-center group-data-[composer-banner-layout=approval]/banner-row:gap-1.5 @max-[560px]:group-data-[composer-banner-layout=approval]/banner-row:col-start-2 @max-[560px]:group-data-[composer-banner-layout=approval]/banner-row:col-end-4 @max-[560px]:group-data-[composer-banner-layout=approval]/banner-row:row-start-2",
        "group-data-[composer-banner-layout=wrap-actions]/banner-row:ms-auto",
        className,
      )}
      {...props}
    />
  );
}

function Children({ className, render, ...props }: RenderProps) {
  return renderAs(render, {
    ...props,
    className: cn("grid gap-px [&_[data-composer-banner-row]]:min-h-5", className),
  });
}

function Scroll({ className, children, ...props }: ComponentProps<"div">) {
  return (
    <div
      className={cn("max-h-[min(24rem,40dvh)] overflow-y-auto overscroll-contain", className)}
      {...props}
    >
      {children}
    </div>
  );
}

function Count({ className, ...props }: ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "inline-flex min-w-(--composer-banner-icon-column,1em) flex-none justify-center font-medium text-muted-foreground tabular-nums",
        className,
      )}
      {...props}
    />
  );
}

function Body({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("min-w-0 ps-8 sm:ps-7", className)} {...props} />;
}

function ToggleIcon({ expanded }: { expanded: boolean }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none flex size-6 items-center justify-center text-muted-foreground"
    >
      <ChevronDownIcon
        className={cn("size-3.5 transition-transform duration-150", !expanded && "rotate-180")}
      />
    </span>
  );
}

function Dismiss({
  className,
  children,
  disabled,
  "aria-label": label = "Dismiss",
  onClick,
  ...props
}: Omit<ComponentProps<"button">, "onClick"> & {
  onClick?: ((event: MouseEvent<HTMLElement>) => void) | undefined;
}) {
  return (
    <IconButton
      {...(props as Record<string, unknown>)}
      label={label}
      size="sm"
      variant="ghost"
      className={cn("size-6 min-w-6", className)}
      isDisabled={disabled ?? false}
      {...(onClick ? { onClick } : {})}
      icon={children ?? <XIcon className="size-3.5" />}
    />
  );
}

export const ComposerBanner = {
  Surface,
  Peek,
  Attachment,
  Dock,
  Column,
  Root,
  Row,
  Icon,
  Content,
  Separator,
  Actions,
  Children,
  Scroll,
  Count,
  Body,
  ToggleIcon,
  Dismiss,
};
