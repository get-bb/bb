import { useComposerHandleContext } from "../../composerHandleContext";

const COMPOSER_FLOATING_LAYER_SELECTOR = [
  '[data-composer-drawer-layer="true"]',
  '[data-chat-composer-floating-layer="true"]',
].join(",");

export const composerFloatingLayerProps = {
  "data-chat-composer-floating-layer": "true",
} as const;

/** A composer menu's trigger, which Astryx hands focus back to when its menu closes. */
function isComposerMenuTrigger(element: Element | null): boolean {
  return (
    element instanceof HTMLElement &&
    element.hasAttribute("aria-haspopup") &&
    element.closest(
      '[data-chat-composer-surface="true"], [data-chat-composer-resting-controls="true"], [data-composer-context-control]',
    ) !== null
  );
}

/**
 * A composer menu, once closed, gives the caret back to the editor rather than leaving focus on
 * its trigger, unless focus went somewhere else on purpose (another control, a field).
 */
export function useComposerMenuProps() {
  const composerRef = useComposerHandleContext();

  return {
    ...composerFloatingLayerProps,
    restoreFocus: () => {
      if (!composerRef) return;
      requestAnimationFrame(() => {
        const activeElement = document.activeElement;
        if (
          activeElement !== null &&
          activeElement !== document.body &&
          !isInsideComposerFloatingLayer(activeElement) &&
          !isComposerMenuTrigger(activeElement)
        ) {
          return;
        }
        composerRef.current?.focusAtEnd();
      });
    },
  };
}

export function isInsideComposerFloatingLayer(
  target: EventTarget | null,
): boolean {
  return (
    target instanceof Element &&
    target.closest(COMPOSER_FLOATING_LAYER_SELECTOR) !== null
  );
}

export function isInsideCollapsedComposerControls(
  target: EventTarget | null,
): boolean {
  return (
    target instanceof Element &&
    target.closest('[data-chat-composer-collapsed-controls="true"]') !== null
  );
}

export function isInsideRestingComposerControlScope(
  target: EventTarget | null,
): boolean {
  return (
    target instanceof Element &&
    (target.closest('[data-chat-composer-resting-controls="true"]') !== null ||
      target.closest('[data-chat-composer-resting-images="true"]') !== null ||
      target.closest("[data-composer-context-control]") !== null ||
      isInsideComposerFloatingLayer(target))
  );
}
