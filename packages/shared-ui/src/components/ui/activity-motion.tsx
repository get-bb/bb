import {
  useCallback,
  type AriaAttributes,
  type CSSProperties,
  type ReactNode,
} from "react";
import { cn } from "../../lib/utils";
import { Icon, type IconName } from "./icon";

export type ActivityMotionKind = "pulse" | "shine" | "spin" | "sweep";

const MOTION_CLASS: Record<ActivityMotionKind, string> = {
  pulse: "bb-motion-pulse",
  shine: "bb-motion-shine",
  spin: "bb-motion-spin",
  sweep: "bb-motion-sweep",
};

const OFFSCREEN_ATTRIBUTE = "data-motion-offscreen";
const DOCUMENT_HIDDEN_ATTRIBUTE = "data-bb-document-hidden";

let offscreenObserver: IntersectionObserver | null = null;
let documentVisibilityTracked = false;

function trackDocumentVisibility(): void {
  if (documentVisibilityTracked) return;
  documentVisibilityTracked = true;
  const sync = () => {
    document.documentElement.toggleAttribute(
      DOCUMENT_HIDDEN_ATTRIBUTE,
      document.visibilityState === "hidden",
    );
  };
  sync();
  document.addEventListener("visibilitychange", sync);
}

function alignPhase(event: Event): void {
  if (!(event.target instanceof Element)) return;
  for (const animation of event.target.getAnimations()) {
    animation.startTime = 0;
  }
}

function observeOffscreen(element: Element): () => void {
  if (typeof IntersectionObserver === "undefined") return () => {};
  trackDocumentVisibility();
  offscreenObserver ??= new IntersectionObserver((entries) => {
    for (const entry of entries) {
      entry.target.toggleAttribute(OFFSCREEN_ATTRIBUTE, !entry.isIntersecting);
    }
  });
  const observer = offscreenObserver;
  observer.observe(element);
  return () => {
    observer.unobserve(element);
    element.removeAttribute(OFFSCREEN_ATTRIBUTE);
  };
}

function trackMotion(element: Element): () => void {
  element.addEventListener("animationstart", alignPhase);
  const stopObserving = observeOffscreen(element);
  return () => {
    element.removeEventListener("animationstart", alignPhase);
    stopObserving();
  };
}

export interface ActivityMotionBinding {
  attach: (element: HTMLElement | null) => (() => void) | undefined;
  className: string | undefined;
  "data-motion": ActivityMotionKind | undefined;
}

export function useActivityMotion(
  motion: ActivityMotionKind,
  active = true,
): ActivityMotionBinding {
  const attach = useCallback(
    (element: HTMLElement | null) =>
      active && element !== null ? trackMotion(element) : undefined,
    [active],
  );
  return {
    attach,
    className: active ? MOTION_CLASS[motion] : undefined,
    "data-motion": active ? motion : undefined,
  };
}

interface ActivityMotionSharedProps {
  motion: ActivityMotionKind;
  active?: boolean;
  as?: "div" | "span";
  className?: string;
  style?: CSSProperties;
  role?: string;
  title?: string;
  "aria-hidden"?: AriaAttributes["aria-hidden"];
  "aria-label"?: string;
  "aria-live"?: "assertive" | "off" | "polite";
  "data-testid"?: string;
}

interface ActivityMotionIconProps extends ActivityMotionSharedProps {
  icon: IconName;
  iconClassName?: string;
  children?: never;
}

interface ActivityMotionContentProps extends ActivityMotionSharedProps {
  icon?: never;
  iconClassName?: never;
  children?: ReactNode;
}

export type ActivityMotionProps =
  | ActivityMotionContentProps
  | ActivityMotionIconProps;

export function ActivityMotion({
  motion,
  active = true,
  as: Element = "span",
  className,
  icon,
  iconClassName,
  children,
  "aria-hidden": ariaHidden,
  "aria-label": ariaLabel,
  ...rest
}: ActivityMotionProps) {
  const isIcon = icon !== undefined;
  const {
    attach,
    className: motionClassName,
    "data-motion": dataMotion,
  } = useActivityMotion(motion, active);
  if (isIcon) {
    return (
      <Element
        ref={attach}
        data-icon-root=""
        className={cn(
          "inline-flex size-6 shrink-0 items-center justify-center",
          motionClassName,
          iconClassName,
          className,
        )}
        data-motion={dataMotion}
        {...rest}
      >
        <Icon
          name={icon}
          className="size-full"
          aria-hidden={ariaHidden}
          aria-label={ariaLabel}
        />
      </Element>
    );
  }
  return (
    <Element
      ref={attach}
      className={cn(motionClassName, className)}
      data-motion={dataMotion}
      aria-hidden={ariaHidden}
      aria-label={ariaLabel}
      {...rest}
    >
      {children}
    </Element>
  );
}
