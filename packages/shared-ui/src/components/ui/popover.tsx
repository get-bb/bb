import * as React from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";

import { cn } from "../../lib/utils";
import { usePortalScopeProps } from "../../lib/portal-scope";
import {
  type ResponsiveOverlayContextValue,
  COMPACT_SHEET_CONTENT_STYLE,
  useAndroidBackDismiss,
  useResponsiveRoot,
  MobileTrigger,
  ResponsiveDrawerShell,
  stripRadixContentProps,
} from "./responsive-overlay.js";
import {
  blurActiveKeyboardInputBeforeOverlayOpen,
  getOverlayTriggerClassName,
  preventOverlayTriggerSelection,
} from "./overlay-trigger.js";
import { useCloseWhenAnchorDetaches } from "./overlay-anchor.js";
import { usePointerCoarse } from "./hooks/use-pointer-coarse.js";

const DESKTOP_POPOVER_SCROLL_CLASS =
  "max-h-[min(var(--radix-popover-content-available-height),calc(100dvh-0.5rem))] overflow-y-auto overflow-x-hidden overscroll-contain";

const ResponsivePopoverContext =
  React.createContext<ResponsiveOverlayContextValue>({
    isCompactViewport: false,
    open: false,
    onOpenChange: () => {},
  });

function useResponsivePopover() {
  return React.useContext(ResponsivePopoverContext);
}

function Popover({
  children,
  open: controlledOpen,
  onOpenChange: controlledOnChange,
  defaultOpen,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  const ctx = useResponsiveRoot(
    controlledOpen,
    controlledOnChange,
    defaultOpen,
  );

  if (ctx.isCompactViewport) {
    return (
      <ResponsivePopoverContext.Provider value={ctx}>
        {children}
      </ResponsivePopoverContext.Provider>
    );
  }

  return (
    <PopoverPrimitive.Root
      open={ctx.open}
      onOpenChange={ctx.onOpenChange}
      {...props}
    >
      <ResponsivePopoverContext.Provider value={ctx}>
        {children}
      </ResponsivePopoverContext.Provider>
    </PopoverPrimitive.Root>
  );
}

const PopoverTrigger = React.forwardRef<
  HTMLButtonElement,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Trigger>
>(({ asChild, children, className, ...props }, ref) => {
  const { isCompactViewport, open, onOpenChange } = useResponsivePopover();
  const anchorRef = useCloseWhenAnchorDetaches(
    ref,
    open && !isCompactViewport,
    onOpenChange,
  );

  if (isCompactViewport) {
    return (
      <MobileTrigger
        ref={ref}
        asChild={asChild}
        open={open}
        onOpenChange={onOpenChange}
        haspopup="dialog"
        className={className}
        {...props}
      >
        {children}
      </MobileTrigger>
    );
  }

  return (
    <PopoverPrimitive.Trigger
      ref={anchorRef}
      asChild={asChild}
      className={getOverlayTriggerClassName(className)}
      onMouseDown={(event) => {
        if (!open) {
          blurActiveKeyboardInputBeforeOverlayOpen();
        }
        preventOverlayTriggerSelection(event);
      }}
      {...props}
    >
      {children}
    </PopoverPrimitive.Trigger>
  );
});
PopoverTrigger.displayName = "PopoverTrigger";

const PopoverContent = React.forwardRef<
  HTMLDivElement,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content> & {
    dismissOnOutsideInteraction?: boolean;
    mobileTitle?: string;
    mobileClassName?: string;
    onMobileContentAnimationEnd?: (open: boolean) => void;
    autoFocusRef?: React.RefObject<HTMLElement | null>;
  }
>(
  (
    {
      className,
      align = "center",
      sideOffset = 4,
      children,
      dismissOnOutsideInteraction = true,
      onInteractOutside,
      mobileTitle,
      mobileClassName,
      onMobileContentAnimationEnd,
      onOpenAutoFocus,
      autoFocusRef,
      ...props
    },
    ref,
  ) => {
    const { isCompactViewport, open, onOpenChange } = useResponsivePopover();
    useAndroidBackDismiss(
      !isCompactViewport && open,
      () => onOpenChange(false),
      props.onEscapeKeyDown,
    );
    const isPointerCoarse = usePointerCoarse();
    const scopeProps = usePortalScopeProps();

    React.useEffect(() => {
      if (!open || isCompactViewport || isPointerCoarse || !autoFocusRef)
        return;
      const frame = window.requestAnimationFrame(() => {
        const target = autoFocusRef.current;
        target?.focus();
        if (target instanceof HTMLInputElement) target.select();
      });
      return () => window.cancelAnimationFrame(frame);
    }, [autoFocusRef, isCompactViewport, isPointerCoarse, open]);

    if (isCompactViewport) {
      const { style, ...domProps } = stripRadixContentProps(props);

      return (
        <ResponsiveDrawerShell
          open={open}
          onOpenChange={onOpenChange}
          srLabel={mobileTitle ?? "Options"}
          closeOnBackdropClick={dismissOnOutsideInteraction}
          contentClassName={mobileClassName}
          onContentAnimationEnd={onMobileContentAnimationEnd}
          onEscapeKeyDown={props.onEscapeKeyDown}
          onPointerDownOutside={props.onPointerDownOutside}
          onInteractOutside={onInteractOutside}
        >
          <div
            ref={ref}
            className={cn("overflow-y-auto px-4 pt-2 pb-4", className)}
            {...domProps}
            style={{ ...style, ...COMPACT_SHEET_CONTENT_STYLE }}
          >
            {children}
          </div>
        </ResponsiveDrawerShell>
      );
    }

    return (
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          ref={ref}
          {...scopeProps}
          align={align}
          sideOffset={sideOffset}
          onOpenAutoFocus={(event) => {
            if (isPointerCoarse || autoFocusRef) event.preventDefault();
            if (!isPointerCoarse) onOpenAutoFocus?.(event);
          }}
          className={cn(
            "z-50 w-96 rounded-md border bg-popover p-4 text-popover-foreground shadow-md outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95",
            DESKTOP_POPOVER_SCROLL_CLASS,
            className,
          )}
          {...props}
          onInteractOutside={(event) => {
            if (!dismissOnOutsideInteraction) event.preventDefault();
            onInteractOutside?.(event);
          }}
        >
          {children}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    );
  },
);
PopoverContent.displayName = "PopoverContent";

const PopoverAnchor = React.forwardRef<
  React.ComponentRef<typeof PopoverPrimitive.Anchor>,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Anchor>
>(({ children, ...props }, ref) => {
  const { isCompactViewport, open, onOpenChange } = useResponsivePopover();
  const anchorRef = useCloseWhenAnchorDetaches(
    ref,
    open && !isCompactViewport,
    onOpenChange,
  );

  if (isCompactViewport) {
    return <>{children}</>;
  }

  return (
    <PopoverPrimitive.Anchor ref={anchorRef} {...props}>
      {children}
    </PopoverPrimitive.Anchor>
  );
});
PopoverAnchor.displayName = "PopoverAnchor";

export { Popover, PopoverTrigger, PopoverContent, PopoverAnchor };
