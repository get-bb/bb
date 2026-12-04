import { Tooltip } from "@astryxdesign/core/Tooltip";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

type Placement = "above" | "below" | "start" | "end";

/**
 * An Astryx Tooltip that is mounted only while it is wanted. Astryx keeps a Tooltip's layer in
 * the DOM next to its trigger at rest, so a long thread would hold a hidden layer per message
 * action, and thread find and copying would read their text. This one mounts the tooltip, in
 * sibling mode on its trigger, once the pointer has rested on the trigger (or it is focused
 * from the keyboard) and drops it when the pointer leaves.
 *
 * Wrap exactly one element; it keeps its own events and accessible name.
 */
export function LazyTooltip({
  content,
  placement = "above",
  delay = 200,
  children,
}: {
  readonly content: ReactNode;
  readonly placement?: Placement;
  readonly delay?: number;
  readonly children: ReactNode;
}) {
  const wrapperRef = useRef<HTMLSpanElement>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [open, setOpen] = useState(false);
  const openedByRef = useRef<"hover" | "focus">("hover");
  const clear = () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
  };
  const show = (wait: number, by: "hover" | "focus") => {
    const anchor = wrapperRef.current?.firstElementChild;
    if (!(anchor instanceof HTMLElement) || content == null || content === "")
      return;
    anchorRef.current = anchor;
    openedByRef.current = by;
    clear();
    if (wait <= 0) setOpen(true);
    else timerRef.current = setTimeout(() => setOpen(true), wait);
  };
  const hide = () => {
    clear();
    setOpen(false);
  };
  useEffect(() => clear, []);
  // Scrolling moves the trigger out from under a resting pointer, so a hovered hint goes when
  // what holds its trigger scrolls. A focused one stays: the trigger is still where focus is.
  useEffect(() => {
    if (!open) return;
    const onScroll = (event: Event) => {
      if (openedByRef.current !== "hover") return;
      const target = event.target;
      const scroller =
        target instanceof Document ? target.documentElement : target;
      if (!(scroller instanceof Node) || !scroller.contains(anchorRef.current))
        return;
      clear();
      setOpen(false);
    };
    window.addEventListener("scroll", onScroll, {
      capture: true,
      passive: true,
    });
    return () =>
      window.removeEventListener("scroll", onScroll, { capture: true });
  }, [open]);
  return (
    <span
      ref={wrapperRef}
      className="contents"
      onPointerEnter={(event) => {
        if (event.pointerType !== "touch") show(delay, "hover");
      }}
      onPointerLeave={hide}
      onPointerDown={hide}
      onFocus={(event) => {
        if (event.target.matches(":focus-visible")) show(0, "focus");
      }}
      onBlur={hide}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) hide();
      }}
    >
      {children}
      {open ? (
        <Tooltip
          anchorRef={anchorRef as RefObject<HTMLElement>}
          isOpen
          content={content}
          placement={placement}
          onOpenChange={(next) => {
            if (!next) hide();
          }}
        />
      ) : null}
    </span>
  );
}
