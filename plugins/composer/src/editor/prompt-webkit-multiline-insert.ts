import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { isNonImeKey } from "@/lib/ime-keyboard";

const PENDING_ENTER_KEYDOWN_WINDOW_MS = 225;

const promptWebKitMultilineInsertKey = new PluginKey(
  "promptWebKitMultilineInsert",
);

export function isAppleWebKit(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /Apple Computer/u.test(navigator.vendor) &&
    /\bAppleWebKit\//u.test(navigator.userAgent)
  );
}

export const PromptWebKitMultilineInsertExtension = Extension.create({
  name: "promptWebKitMultilineInsert",

  addProseMirrorPlugins() {
    const editor = this.editor;
    let inMultilineInsert = false;
    let resetMultilineTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingEnterKeyDown = false;
    let pendingEnterTimer: ReturnType<typeof setTimeout> | null = null;

    const clearResetMultilineTimer = () => {
      if (resetMultilineTimer !== null) {
        clearTimeout(resetMultilineTimer);
        resetMultilineTimer = null;
      }
    };

    const clearPendingEnterKeyDown = () => {
      pendingEnterKeyDown = false;
      if (pendingEnterTimer !== null) {
        clearTimeout(pendingEnterTimer);
        pendingEnterTimer = null;
      }
    };

    const markInMultilineInsert = () => {
      inMultilineInsert = true;
      clearResetMultilineTimer();
      resetMultilineTimer = setTimeout(() => {
        inMultilineInsert = false;
        resetMultilineTimer = null;
      }, 0);
    };

    const splitParagraph = () => {
      editor
        .chain()
        .splitBlock({ keepMarks: false })
        .scrollIntoView()
        .setMeta("uiEvent", "input")
        .run();
    };

    return [
      new Plugin({
        key: promptWebKitMultilineInsertKey,
        view() {
          return {
            destroy() {
              inMultilineInsert = false;
              clearResetMultilineTimer();
              clearPendingEnterKeyDown();
            },
          };
        },
        props: {
          handleDOMEvents: {
            keydown(view, event) {
              if (!isAppleWebKit() || !view.editable) return false;
              if (
                !event.defaultPrevented &&
                !view.composing &&
                isNonImeKey(event, "Enter")
              ) {
                clearPendingEnterKeyDown();
                pendingEnterKeyDown = true;
                pendingEnterTimer = setTimeout(() => {
                  pendingEnterKeyDown = false;
                  pendingEnterTimer = null;
                }, PENDING_ENTER_KEYDOWN_WINDOW_MS);
              }
              return false;
            },
            beforeinput(view, event) {
              if (
                !isAppleWebKit() ||
                !view.editable ||
                view.composing ||
                !(event instanceof InputEvent) ||
                event.isComposing
              ) {
                return false;
              }

              if (
                event.inputType === "insertParagraph" ||
                event.inputType === "insertLineBreak"
              ) {
                if (pendingEnterKeyDown) {
                  clearPendingEnterKeyDown();
                  return false;
                }
                event.preventDefault();
                markInMultilineInsert();
                splitParagraph();
                return true;
              }

              if (event.inputType === "insertText") {
                clearPendingEnterKeyDown();
                if (
                  inMultilineInsert &&
                  typeof event.data === "string" &&
                  event.data.length > 0
                ) {
                  event.preventDefault();
                  const lines = event.data.split(/\r\n?|\n/u);
                  for (const [index, line] of lines.entries()) {
                    if (index > 0) {
                      splitParagraph();
                    }
                    if (line.length > 0) {
                      view.dispatch(
                        view.state.tr
                          .insertText(line)
                          .scrollIntoView()
                          .setMeta("uiEvent", "input"),
                      );
                    }
                  }
                  return true;
                }
              }

              return false;
            },
          },
        },
      }),
    ];
  },
});
