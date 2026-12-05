import { InfoIcon } from "~/lib/icons";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { cn } from "~/lib/utils";
import { Banner } from "@astryxdesign/core/Banner";
import { HoverCard } from "@astryxdesign/core/HoverCard";
import { IconButton } from "@astryxdesign/core/IconButton";
import { ComposerBanner, type ComposerBannerVariant } from "./ComposerBanner";
import { observeResize } from "~/lib/observeResize";

// Match the duration-220 exit transition before removing a dismissed notice.
const DISMISS_TRANSITION_MS = 220;

export interface ComposerBannerStackItem {
  readonly id: string;
  readonly variant: ComposerBannerVariant;
  readonly priority?: "urgent" | "activity" | "notice";
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly children?: ReactNode;
  readonly actions?: ReactNode;
  readonly dismissLabel?: string;
  readonly onDismiss?: () => void;
}

export type ComposerBannerStackContent = Pick<
  ComposerBannerStackItem,
  "id" | "variant" | "priority"
> & { readonly content: ReactNode };

type ComposerBannerStackEntry =
  | ComposerBannerStackItem
  | ComposerBannerStackContent;

function bannerPriority(item: ComposerBannerStackEntry) {
  if (
    item.priority === "urgent" ||
    item.variant === "error" ||
    item.variant === "warning"
  ) {
    return 0;
  }
  if (item.priority === "activity") {
    return 1;
  }
  return 2;
}

interface ComposerBannerStackProps {
  readonly className?: string;
  readonly items: ReadonlyArray<ComposerBannerStackEntry>;
  readonly attachedAbove?: ReactNode;
}

export function ComposerBannerStack({
  className,
  items,
  attachedAbove,
}: ComposerBannerStackProps) {
  const [stackExpanded, setStackExpanded] = useState(false);
  const noticesRef = useRef<HTMLDivElement>(null);
  const peekRef = useRef<HTMLButtonElement>(null);
  const expandedItemsRef = useRef<HTMLDivElement>(null);
  const pendingFocusRef = useRef<"peek" | "notice" | null>(null);
  const expandedItemsId = useId();
  const [requestedExitingItemId, setExitingItemId] = useState<string | null>(
    null,
  );
  const dismissTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exitingItemId =
    requestedExitingItemId !== null &&
    items.some((item) => item.id === requestedExitingItemId)
      ? requestedExitingItemId
      : null;

  useEffect(() => {
    return () => {
      if (dismissTimeoutRef.current) {
        clearTimeout(dismissTimeoutRef.current);
      }
    };
  }, []);

  // A stack that shrinks to one banner collapses, so the next stack starts collapsed.
  if (items.length < 2 && stackExpanded) {
    setStackExpanded(false);
  }

  useLayoutEffect(() => {
    if (stackExpanded && pendingFocusRef.current === "notice") {
      pendingFocusRef.current = null;
      const firstControl = expandedItemsRef.current?.querySelector<HTMLElement>(
        'button:not(:disabled), a[href], input:not(:disabled), [tabindex="0"]',
      );
      (firstControl ?? expandedItemsRef.current)?.focus({
        preventScroll: true,
      });
    } else if (!stackExpanded && pendingFocusRef.current === "peek") {
      pendingFocusRef.current = null;
      peekRef.current?.focus({ preventScroll: true });
    }
  }, [stackExpanded]);

  const orderedItems = items.toSorted(
    (a, b) => bannerPriority(a) - bannerPriority(b),
  );
  const frontItem = orderedItems[0];
  if (!frontItem) {
    return (
      <>
        {null}
        {attachedAbove}
        {null}
      </>
    );
  }
  const stackedItems = orderedItems.slice(1);
  const hasStack = stackedItems.length > 0;
  const showCollapsedStackCap = hasStack && exitingItemId !== frontItem.id;
  const firstStackedItem = stackedItems[0];

  const requestDismiss = (item: ComposerBannerStackEntry) => {
    if (!("onDismiss" in item) || !item.onDismiss || exitingItemId) {
      return;
    }
    setExitingItemId(item.id);
    if (dismissTimeoutRef.current) {
      clearTimeout(dismissTimeoutRef.current);
    }
    dismissTimeoutRef.current = setTimeout(() => {
      dismissTimeoutRef.current = null;
      item.onDismiss?.();
    }, DISMISS_TRANSITION_MS);
  };

  return (
    <>
      {hasStack ? (
        <div
          ref={noticesRef}
          data-composer-banner-stack="true"
          data-chat-composer-collapsed-controls="true"
          className={cn("relative z-20 min-h-3", stackExpanded && "z-50")}
          onPointerEnter={(event) => {
            if (event.pointerType === "touch") return;
            if (document.activeElement === peekRef.current) {
              pendingFocusRef.current = "notice";
            }
            setStackExpanded(true);
          }}
          onPointerLeave={(event) => {
            if (!event.currentTarget.contains(document.activeElement))
              setStackExpanded(false);
          }}
          onBlurCapture={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget) &&
              !event.currentTarget.matches(":hover")
            ) {
              setStackExpanded(false);
            }
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || !stackExpanded) return;
            event.preventDefault();
            event.stopPropagation();
            pendingFocusRef.current = "peek";
            setStackExpanded(false);
          }}
        >
          {showCollapsedStackCap && firstStackedItem ? (
            <ComposerBanner.Peek
              ref={peekRef}
              variant={firstStackedItem.variant}
              aria-label="Show other notices"
              aria-expanded={stackExpanded}
              aria-controls={expandedItemsId}
              aria-hidden={stackExpanded || undefined}
              tabIndex={stackExpanded ? -1 : 0}
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                pendingFocusRef.current = "notice";
                setStackExpanded(true);
              }}
              className={cn(
                stackExpanded && "pointer-events-none invisible opacity-0",
              )}
            />
          ) : null}
          <div
            id={expandedItemsId}
            ref={expandedItemsRef}
            role="group"
            aria-label="Other notices"
            tabIndex={-1}
            data-composer-banner-stack-expanded-items="true"
            className={cn(
              "grid transition-[grid-template-rows] duration-150 ease-out focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
              stackExpanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
            )}
          >
            {/* Clip only the collapsing axis: at fractional widths a horizontal clip
                shaves the notice's right border. */}
            <div className="min-h-0 overflow-y-clip">
              <div
                className={cn(
                  "transform-gpu space-y-2 pb-2 transition-[opacity,transform] duration-150 ease-out will-change-transform",
                  stackExpanded
                    ? "pointer-events-auto visible translate-y-0 opacity-100"
                    : "pointer-events-none invisible translate-y-1 opacity-0",
                )}
              >
                {stackedItems.map((item) => (
                  <div
                    key={item.id}
                    className={cn(
                      "transition-[opacity,translate] duration-220 ease-in",
                      exitingItemId === item.id
                        ? "pointer-events-none translate-y-28 opacity-0"
                        : "opacity-100",
                    )}
                  >
                    <ComposerBannerStackAlert
                      item={item}
                      attached={false}
                      exiting={exitingItemId === item.id}
                      onDismissRequest={() => requestDismiss(item)}
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : null}
      {attachedAbove}
      <ComposerBanner.Attachment
        className={className}
        data-composer-banner-drawer="true"
        data-chat-composer-collapsed-controls="true"
      >
        <div
          key={frontItem.id}
          className={cn(
            "relative z-10 transition-[opacity,translate] duration-220 ease-in",
            exitingItemId === frontItem.id
              ? "pointer-events-none translate-y-16 opacity-0"
              : "opacity-100",
          )}
          onPointerDownCapture={() => {
            setStackExpanded(false);
            const activeElement = document.activeElement;
            if (
              activeElement instanceof HTMLElement &&
              noticesRef.current?.contains(activeElement)
            ) {
              activeElement.blur();
            }
          }}
        >
          <ComposerBannerStackAlert
            item={frontItem}
            attached
            exiting={exitingItemId === frontItem.id}
            onDismissRequest={() => requestDismiss(frontItem)}
          />
        </div>
      </ComposerBanner.Attachment>
    </>
  );
}

function NoticeText({
  children,
  className,
  detailsLabel,
}: {
  readonly children: ReactNode;
  readonly className: string;
  readonly detailsLabel: string;
}) {
  const textRef = useRef<HTMLSpanElement>(null);
  const detailsRef = useRef<HTMLButtonElement>(null);
  const [showDetails, setShowDetails] = useState(false);

  useLayoutEffect(() => {
    const text = textRef.current;
    if (!text) return;
    const measure = () => {
      // Ignore the space taken by the details button itself so it cannot
      // sustain its own overflow after the text would otherwise fit.
      const recoveredWidth = detailsRef.current
        ? detailsRef.current.offsetWidth + 4
        : 0;
      const hidden = getComputedStyle(text).position === "absolute";
      setShowDetails(
        hidden ||
          [text, ...text.querySelectorAll("*")].some(
            (element) =>
              element.scrollWidth > element.clientWidth + recoveredWidth,
          ),
      );
    };
    measure();
    const stopObserving = observeResize(text, measure);
    const mutations = new MutationObserver(measure);
    mutations.observe(text, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => {
      stopObserving();
      mutations.disconnect();
    };
  }, []);

  return (
    <span className="contents">
      <span ref={textRef} className={className}>
        {children}
      </span>
      {showDetails ? (
        <HoverCard
          label="Notice details"
          placement="above"
          touchTrigger="tap"
          content={
            <div className="max-h-[min(24rem,40dvh)] max-w-[min(30rem,calc(100vw-2rem))] overflow-y-auto text-xs whitespace-normal wrap-anywhere">
              {children}
            </div>
          }
        >
          <IconButton
            ref={detailsRef}
            size="sm"
            variant="ghost"
            label={detailsLabel}
            className="size-6 min-w-6 flex-none"
            icon={<InfoIcon className="size-3.5" />}
          />
        </HoverCard>
      ) : null}
    </span>
  );
}

const BANNER_STATUS: Record<
  ComposerBannerVariant,
  "error" | "warning" | "success" | null
> = {
  default: null,
  info: null,
  success: "success",
  warning: "warning",
  error: "error",
};

function ComposerBannerStackAlert({
  item,
  attached,
  exiting,
  onDismissRequest,
}: {
  readonly item: ComposerBannerStackEntry;
  readonly attached: boolean;
  readonly exiting: boolean;
  readonly onDismissRequest: () => void;
}) {
  if ("content" in item) {
    return (
      <ComposerBanner.Root
        density="comfortable"
        placement={attached ? "attached" : "floating"}
        variant={item.variant}
      >
        {item.content}
      </ComposerBanner.Root>
    );
  }
  const status = BANNER_STATUS[item.variant];
  if (status) {
    // Status notices (errors, warnings, a success) are Astryx banners: a card of their own
    // above the composer rather than a drawer tucked under it.
    return (
      <Banner
        data-slot="composer-banner"
        data-composer-banner-kind="card"
        role="alert"
        status={status}
        elevation={attached ? "low" : "med"}
        icon={item.icon ?? undefined}
        title={item.title}
        description={item.description}
        endContent={item.actions ?? undefined}
        isDismissable={item.onDismiss !== undefined && !exiting}
        dismissLabel={item.dismissLabel ?? "Dismiss warning"}
        onDismiss={onDismissRequest}
        collapsible={item.children ? { defaultIsOpen: false } : false}
        className="text-sm"
      >
        {item.children}
      </Banner>
    );
  }
  return (
    <ComposerBanner.Root
      role="alert"
      placement={attached ? "attached" : "floating"}
      variant={item.variant}
      density="comfortable"
    >
      <ComposerBanner.Row
        layout={item.priority === "activity" ? "inline" : "wrap-actions"}
        className={
          item.icon == null
            ? "ps-1 grid-cols-[minmax(0,1fr)_auto] not-has-[>[data-slot=composer-banner-actions]]:grid-cols-[minmax(0,1fr)]"
            : undefined
        }
      >
        {item.icon == null ? null : (
          <ComposerBanner.Icon className="h-(--composer-banner-icon-column) self-start">
            {item.icon}
          </ComposerBanner.Icon>
        )}
        <ComposerBanner.Content className="whitespace-nowrap">
          <NoticeText
            detailsLabel="Show title details"
            className="min-w-0 truncate font-medium leading-7 sm:leading-6"
          >
            {item.title}
          </NoticeText>
          {item.description ? (
            <NoticeText
              detailsLabel="Show notice details"
              className="w-0 min-w-0 grow truncate text-muted-foreground @max-[400px]:sr-only"
            >
              {item.description}
            </NoticeText>
          ) : null}
        </ComposerBanner.Content>
        {item.actions || item.onDismiss ? (
          <ComposerBanner.Actions>
            {item.actions}
            {item.onDismiss ? (
              <ComposerBanner.Dismiss
                aria-label={item.dismissLabel ?? "Dismiss warning"}
                disabled={exiting}
                onClick={onDismissRequest}
              />
            ) : null}
          </ComposerBanner.Actions>
        ) : null}
      </ComposerBanner.Row>
      {item.children ? (
        <ComposerBanner.Children>{item.children}</ComposerBanner.Children>
      ) : null}
    </ComposerBanner.Root>
  );
}
