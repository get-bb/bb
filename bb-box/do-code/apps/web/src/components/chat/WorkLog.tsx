import {
  createContext,
  use,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type ReactNode,
} from "react";
import { cn } from "../../lib/utils";

/**
 * do-code: true for the lines a line of the work log unfolds to. They stand at their parent's
 * label, a step in from its icon, and carry no icon of their own: the parent's says what they
 * are, and a second one a column over was the same glyph stacked twice. (A line that failed
 * keeps its mark.)
 */
export const WorkLogNestedCtx = createContext(false);

/** Groups may span virtualized timeline items. Each part owns its trailing space. */
export function WorkLogBlock({
  layout = "standalone",
  continues = false,
  nested = false,
  children,
}: {
  layout?: "standalone" | "group-header" | "group-content";
  continues?: boolean | undefined;
  /** Under a turn's unfolded headline: a step in, as a group's own rows are under it. */
  nested?: boolean | undefined;
  children: ReactNode;
}) {
  const steps = (nested ? 1 : 0) + (layout === "group-content" ? 1 : 0);
  return (
    <WorkLogNestedCtx value={steps > 0}>
      <div
        className={cn(
          continues || layout === "group-header"
            ? "pb-0"
            : layout === "group-content"
              ? "pb-1"
              : "pb-2",
          // What a line unfolds to starts where its parent's label does (the parent's 14px icon
          // and the 6px after it); under a parent that is itself unfolded, a step further.
          steps === 1 && "ps-5",
          steps === 2 && "ps-9",
        )}
      >
        {children}
      </div>
    </WorkLogNestedCtx>
  );
}

export function WorkLogList({ children }: { children: ReactNode }) {
  return <div className="flex min-w-0 flex-col">{children}</div>;
}

type RowContent = {
  icon?: ReactNode;
  /** The icon says something its label does not (a failure, a warning): shown nested too. */
  keepIcon?: boolean | undefined;
  label: ReactNode;
  trailing?: ReactNode;
  wrapLabel?: boolean;
};

function WorkLogLine({
  icon: givenIcon,
  keepIcon,
  label,
  trailing,
  wrapLabel,
}: RowContent) {
  const nested = use(WorkLogNestedCtx);
  const icon = nested && !keepIcon ? null : givenIcon;
  return (
    <div
      className={cn(
        "flex min-h-6 min-w-0 gap-1.5 text-[13px] leading-5 select-none [&_*]:select-none",
        wrapLabel ? "items-start" : "items-center",
      )}
    >
      <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
        {icon ? (
          // do-code: bb's 14px leading icon.
          <span className="relative w-3.5 shrink-0 leading-0">
            <span className="inline-block size-3.5 overflow-hidden align-[calc(0.5cap_-_0.4375rem)]">
              <span className="flex size-full items-center justify-center [&_img]:size-3.5! [&_svg]:size-3.5! [&>*]:size-3.5!">
                {icon}
              </span>
            </span>
          </span>
        ) : null}
        <div
          className={cn(
            "min-w-0 flex-1 text-secondary-label",
            !wrapLabel && "truncate [&_*]:whitespace-nowrap",
          )}
        >
          {label}
        </div>
      </div>
      {trailing}
    </div>
  );
}

const interactionClassName =
  "cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70";

// The line inside is min-h-6, so every work row is 24px, like toggle and subagent rows.
function rowClassName(interactive: boolean) {
  return cn(
    "group/timeline-row relative w-full min-w-0 rounded-md px-0.5 text-left transition-colors",
    interactive && interactionClassName,
  );
}

/** Div-based disclosure supports selectable detail and nested actions in an entry. */
export function WorkLogRow({
  icon,
  keepIcon,
  label,
  trailing,
  wrapLabel = false,
  children,
  ...rowProps
}: RowContent & Omit<ComponentProps<"div">, "className" | "style">) {
  const className = rowClassName(rowProps.onClick !== undefined);
  return (
    <div {...rowProps} className={className}>
      <WorkLogLine
        icon={icon}
        keepIcon={keepIcon}
        label={label}
        trailing={trailing}
        wrapLabel={wrapLabel}
      />
      {children}
    </div>
  );
}

const LIVE_EDGE_PX = 4;

export function WorkLogDetails({
  children,
  kind = "text",
  followLive = false,
}: {
  children: ReactNode;
  kind?: "text" | "panel" | "media";

  followLive?: boolean;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const atLiveEdgeRef = useRef(true);
  // No deps: each streamed chunk re-renders this, and pinning before paint
  // shows the new text without a visible jump.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (followLive && atLiveEdgeRef.current && scroller) {
      scroller.scrollTop = scroller.scrollHeight;
    }
  });
  return (
    <div
      ref={scrollerRef}
      onScroll={(event) => {
        const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
        atLiveEdgeRef.current =
          scrollHeight - scrollTop - clientHeight <= LIVE_EDGE_PX;
      }}
      className={cn(
        "cursor-auto",
        kind === "text"
          ? "ms-5 flex max-h-96 flex-col gap-3 overflow-auto px-0.5 py-1 select-text"
          : kind === "panel"
            ? "mt-0.5 mb-1.5 pb-2"
            : "mt-1",
      )}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {children}
    </div>
  );
}
