import { useEffect, useRef, useState } from "react";
import { useIsSidebarFramed } from "./sidebar.js";
import {
  OverflowFade,
  type OverflowFadeTone,
} from "@bb/shared-ui/overflow-fade";

function observeScrollerPath(
  observer: MutationObserver,
  source: HTMLElement,
  host: HTMLElement,
) {
  for (let node: HTMLElement | null = source; node; node = node.parentElement) {
    observer.observe(node, {
      childList: true,
      attributeFilter: ["hidden", "class", "style"],
    });
    if (node === host) break;
  }
}

export function TitleBarScrollFade({ tone }: { tone: OverflowFadeTone }) {
  const isFramed = useIsSidebarFramed();
  const fadeRef = useRef<HTMLDivElement>(null);
  const [isScrolledUnder, setIsScrolledUnder] = useState(false);

  useEffect(() => {
    const host = fadeRef.current?.parentElement;
    if (!host) return;
    const sources = new Set<HTMLElement>();
    const atTop = (element: HTMLElement) =>
      Math.abs(
        element.getBoundingClientRect().top - host.getBoundingClientRect().top,
      ) <= 1;

    const observer = new MutationObserver(() => refresh());
    const refresh = () => {
      observer.disconnect();
      let visible = false;
      for (const source of sources) {
        if (!host.contains(source)) {
          sources.delete(source);
          continue;
        }
        const shown =
          source.checkVisibility?.({ visibilityProperty: true }) ??
          !source.closest("[hidden]");
        if (shown && source.scrollTop <= 0) {
          sources.delete(source);
          continue;
        }
        if (shown && atTop(source)) visible = true;

        observeScrollerPath(observer, source, host);
      }
      setIsScrolledUnder(visible);
    };

    const handleScroll = (event: Event) => {
      const scroller = event.target;
      if (!(scroller instanceof HTMLElement)) return;
      if (scroller.scrollTop > 0 && atTop(scroller)) {
        if (sources.has(scroller)) return;
        sources.add(scroller);
      } else if (!sources.delete(scroller)) {
        return;
      }
      refresh();
    };
    host.addEventListener("scroll", handleScroll, {
      capture: true,
      passive: true,
    });
    return () => {
      observer.disconnect();
      host.removeEventListener("scroll", handleScroll, { capture: true });
    };
  }, [isFramed]);

  if (!isFramed) return null;
  return (
    <div
      ref={fadeRef}
      aria-hidden
      data-testid="title-bar-scroll-fade"
      data-visible={isScrolledUnder ? "" : undefined}
      className="pointer-events-none absolute inset-x-0 top-0 z-20 h-6 opacity-0 transition-opacity duration-150 data-[visible]:opacity-100"
    >
      <OverflowFade placement="above" inset tone={tone} />
    </div>
  );
}
