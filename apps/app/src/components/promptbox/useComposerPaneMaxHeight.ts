import { useEffect, useState, type RefObject } from "react";
import { useCompactPointerCoarse } from "@bb/shared-ui/hooks/use-pointer-coarse";
import { observeSharedResize } from "@bb/shared-ui/lib/shared-resize-observer";
import { useBottomAnchoredScroll } from "@/components/ui/bottom-anchored-scroll-body";
import { composerRootWithin } from "@/lib/pane-composer-focus";

function getComposerPaneMaxHeight({
  viewportHeight,
  paneHeight,
  composerHeight,
}: {
  viewportHeight: number;
  paneHeight: number;
  composerHeight: number;
}): number {
  return Math.floor(viewportHeight - (paneHeight - composerHeight));
}

export function useComposerPaneMaxHeight(
  shellRef: RefObject<HTMLElement | null>,
): number | undefined {
  const compactTouch = useCompactPointerCoarse();
  const getScrollElement = useBottomAnchoredScroll()?.getScrollElement;
  const [maxHeight, setMaxHeight] = useState<number>();

  useEffect(() => {
    if (!compactTouch) return;
    const shell = shellRef.current;
    const pane = shell?.parentElement;
    const viewport = getScrollElement?.();
    if (!shell || !pane || !viewport) return;

    const measure = () => {
      const composerRoot = composerRootWithin(shell);
      if (!composerRoot) return;
      const nextMaxHeight = getComposerPaneMaxHeight({
        viewportHeight: viewport.clientHeight,
        paneHeight: pane.getBoundingClientRect().height,
        composerHeight: composerRoot.getBoundingClientRect().height,
      });
      setMaxHeight((currentMaxHeight) =>
        currentMaxHeight === nextMaxHeight ? currentMaxHeight : nextMaxHeight,
      );
    };
    measure();
    const unobserve = observeSharedResize([viewport, pane, shell], {
      read: () => undefined,
      write: measure,
    });
    window.addEventListener("resize", measure);
    return () => {
      unobserve();
      window.removeEventListener("resize", measure);
    };
  }, [compactTouch, getScrollElement, shellRef]);

  return compactTouch ? maxHeight : undefined;
}
