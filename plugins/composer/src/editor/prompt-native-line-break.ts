import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { isNonImeKey } from "@/lib/ime-keyboard";

interface EditorViewDomObserver {
  domObserver: { flushSoon(): void; forceFlush(): void };
}

const NATIVE_LINE_BREAK_INPUT_TYPES = new Set([
  "insertParagraph",
  "insertLineBreak",
]);

const FOLLOW_UP_INPUT_EVENTS = [
  "keydown",
  "pointerdown",
  "click",
  "paste",
] as const;

function isAppleWebKit(): boolean {
  return (
    typeof navigator !== "undefined" && /Apple Computer/u.test(navigator.vendor)
  );
}

function deferNativeLineBreakReads(view: EditorView): () => void {
  const { domObserver } = view as EditorView & EditorViewDomObserver;
  const { ownerDocument } = view.dom;
  let pendingRead = false;
  let enterKeyDown: KeyboardEvent | null = null;

  const readPendingLineBreak = () => {
    if (!pendingRead) return;
    pendingRead = false;
    domObserver.forceFlush();
  };
  const onEditorKeyDown = (event: KeyboardEvent) => {
    if (!isNonImeKey(event, "Enter")) {
      enterKeyDown = null;
      return;
    }
    enterKeyDown = event;
    setTimeout(() => {
      if (enterKeyDown === event) enterKeyDown = null;
    }, 0);
  };
  const onBeforeInput = (event: InputEvent) => {
    const fromEnterKey =
      enterKeyDown !== null && !enterKeyDown.defaultPrevented;
    enterKeyDown = null;
    if (
      fromEnterKey ||
      view.composing ||
      !NATIVE_LINE_BREAK_INPUT_TYPES.has(event.inputType) ||
      !isAppleWebKit()
    ) {
      return;
    }
    pendingRead = true;
    domObserver.flushSoon();
    setTimeout(readPendingLineBreak, 0);
  };

  for (const type of FOLLOW_UP_INPUT_EVENTS) {
    ownerDocument.addEventListener(type, readPendingLineBreak, true);
  }
  view.dom.addEventListener("keydown", onEditorKeyDown, true);
  view.dom.addEventListener("beforeinput", onBeforeInput, true);
  return () => {
    for (const type of FOLLOW_UP_INPUT_EVENTS) {
      ownerDocument.removeEventListener(type, readPendingLineBreak, true);
    }
    view.dom.removeEventListener("keydown", onEditorKeyDown, true);
    view.dom.removeEventListener("beforeinput", onBeforeInput, true);
  };
}

export const PromptNativeLineBreakExtension = Extension.create({
  name: "promptNativeLineBreak",

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("promptNativeLineBreak"),
        view(view) {
          return { destroy: deferNativeLineBreakReads(view) };
        },
      }),
    ];
  },
});
