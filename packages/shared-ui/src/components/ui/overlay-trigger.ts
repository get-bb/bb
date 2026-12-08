import type { MouseEvent } from "react";
import { cn } from "../../lib/utils";

const OVERLAY_TRIGGER_CLASS_NAME = "select-none";

type OverlayTriggerClassNameResolver = (className?: string) => string;

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

export const getOverlayTriggerClassName: OverlayTriggerClassNameResolver = (
  className,
) => cn(OVERLAY_TRIGGER_CLASS_NAME, className);

function isKeyboardInputElement(element: Element): element is HTMLElement {
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLInputElement) {
    return (
      !element.disabled &&
      !element.readOnly &&
      !NON_TEXT_INPUT_TYPES.has(element.type)
    );
  }
  if (!(element instanceof HTMLElement)) return false;

  return (
    element.isContentEditable ||
    element.closest("[contenteditable='true']") !== null
  );
}

export function blurActiveKeyboardInputWithin(container: Element | null): void {
  if (typeof document === "undefined") return;

  const activeElement = document.activeElement;
  if (!activeElement || !isKeyboardInputElement(activeElement)) return;
  if (container !== null && !container.contains(activeElement)) return;

  activeElement.blur();
}

export function blurActiveKeyboardInputBeforeOverlayOpen(): void {
  blurActiveKeyboardInputWithin(null);
}

export function blurActiveKeyboardInputBeforeOverlayClose(): void {
  blurActiveKeyboardInputWithin(null);
}

export function preventOverlayTriggerSelection(event: MouseEvent): void {
  event.preventDefault();
}

const INPUT_MODALITY = Symbol.for("bb.overlay-trigger.input-modality");
type InputModality = { lastInputWasKeyboard: boolean };

function trackInputModality(
  page: Document & { [INPUT_MODALITY]?: InputModality },
): InputModality {
  const existing = page[INPUT_MODALITY];
  if (existing) return existing;

  const state = { lastInputWasKeyboard: false };
  page.addEventListener(
    "keydown",
    () => {
      state.lastInputWasKeyboard = true;
    },
    { capture: true },
  );
  page.addEventListener(
    "pointerdown",
    () => {
      state.lastInputWasKeyboard = false;
    },
    { capture: true },
  );
  page[INPUT_MODALITY] = state;
  return state;
}

const inputModality =
  typeof document === "undefined" ? undefined : trackInputModality(document);

export function isLastInputKeyboard(): boolean {
  return inputModality?.lastInputWasKeyboard ?? false;
}
