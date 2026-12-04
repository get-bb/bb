// @vitest-environment jsdom

import { Editor } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  promptEditorContentFromValue,
  promptEditorValueFromDoc,
} from "./prompt-editor-serialization";
import { PromptWebKitMultilineInsertExtension } from "./prompt-webkit-multiline-insert";

const IOS_WEBKIT_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) " +
  "AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

const CHROME_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " +
  "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

function setBrowserIdentity(vendor: string, userAgent: string) {
  Object.defineProperty(navigator, "vendor", {
    configurable: true,
    value: vendor,
  });
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value: userAgent,
  });
}

function createTestEditor(initialText: string) {
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({
    element,
    extensions: [
      Document,
      Paragraph,
      Text,
      PromptWebKitMultilineInsertExtension,
    ],
    content: promptEditorContentFromValue({
      text: initialText,
      mentions: [],
    }),
  });
  editor.commands.focus("end");
  return {
    editor,
    cleanup() {
      editor.destroy();
      element.remove();
    },
  };
}

function dispatchBeforeInput(
  target: HTMLElement,
  init: { inputType: string; data?: string | null; isComposing?: boolean },
): InputEvent {
  const event = new InputEvent("beforeinput", {
    bubbles: true,
    cancelable: true,
    inputType: init.inputType,
    data: init.data ?? null,
    isComposing: init.isComposing ?? false,
  });
  target.dispatchEvent(event);
  return event;
}

describe("PromptWebKitMultilineInsertExtension", () => {
  const originalVendor = navigator.vendor;
  const originalUserAgent = navigator.userAgent;

  beforeEach(() => {
    vi.useFakeTimers();
    setBrowserIdentity("Apple Computer, Inc.", IOS_WEBKIT_UA);
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    setBrowserIdentity(originalVendor, originalUserAgent);
  });

  it("handles WebKit multi-paragraph beforeinput sequences without dropping later paragraphs", () => {
    const { editor, cleanup } = createTestEditor("Existing text. ");
    try {
      const dom = editor.view.dom;

      const firstTextEvent = dispatchBeforeInput(dom, {
        inputType: "insertText",
        data: "First paragraph.",
      });
      expect(firstTextEvent.defaultPrevented).toBe(false);
      editor.view.dispatch(editor.state.tr.insertText("First paragraph."));

      const break1 = dispatchBeforeInput(dom, {
        inputType: "insertParagraph",
      });
      const break2 = dispatchBeforeInput(dom, {
        inputType: "insertParagraph",
      });
      expect(break1.defaultPrevented).toBe(true);
      expect(break2.defaultPrevented).toBe(true);

      const secondTextEvent = dispatchBeforeInput(dom, {
        inputType: "insertText",
        data: "Second paragraph. ",
      });
      expect(secondTextEvent.defaultPrevented).toBe(true);

      expect(promptEditorValueFromDoc(editor.state.doc).text).toBe(
        "Existing text. First paragraph.\n\nSecond paragraph. ",
      );

      vi.advanceTimersByTime(0);
      const laterTextEvent = dispatchBeforeInput(dom, {
        inputType: "insertText",
        data: "x",
      });
      expect(laterTextEvent.defaultPrevented).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("preserves three paragraphs and insertLineBreak in one sequence", () => {
    const { editor, cleanup } = createTestEditor("Intro. ");
    try {
      const dom = editor.view.dom;

      editor.view.dispatch(editor.state.tr.insertText("Para one."));
      dispatchBeforeInput(dom, { inputType: "insertParagraph" });
      dispatchBeforeInput(dom, { inputType: "insertParagraph" });
      dispatchBeforeInput(dom, { inputType: "insertText", data: "Para two." });
      dispatchBeforeInput(dom, { inputType: "insertLineBreak" });
      dispatchBeforeInput(dom, {
        inputType: "insertText",
        data: "Para three.",
      });

      expect(promptEditorValueFromDoc(editor.state.doc).text).toBe(
        "Intro. Para one.\n\nPara two.\nPara three.",
      );
    } finally {
      cleanup();
    }
  });

  it("does not intercept insertParagraph that follows an unhandled Enter keydown", () => {
    const { editor, cleanup } = createTestEditor("First line");
    try {
      const dom = editor.view.dom;

      dom.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Enter",
          keyCode: 13,
        }),
      );

      const breakEvent = dispatchBeforeInput(dom, {
        inputType: "insertParagraph",
      });
      expect(breakEvent.defaultPrevented).toBe(false);
      expect(promptEditorValueFromDoc(editor.state.doc).text).toBe(
        "First line\n",
      );
    } finally {
      cleanup();
    }
  });

  it("ignores non-Apple-WebKit browsers", () => {
    setBrowserIdentity("Google Inc.", CHROME_UA);
    const { editor, cleanup } = createTestEditor("Existing text. ");
    try {
      const dom = editor.view.dom;
      const breakEvent = dispatchBeforeInput(dom, {
        inputType: "insertParagraph",
      });
      expect(breakEvent.defaultPrevented).toBe(false);
    } finally {
      cleanup();
    }
  });

  it("ignores composing and non-editable beforeinput events", () => {
    const { editor, cleanup } = createTestEditor("Existing text. ");
    try {
      const dom = editor.view.dom;

      const composingBreak = dispatchBeforeInput(dom, {
        inputType: "insertParagraph",
        isComposing: true,
      });
      expect(composingBreak.defaultPrevented).toBe(false);

      editor.setEditable(false);
      const readOnlyBreak = dispatchBeforeInput(dom, {
        inputType: "insertParagraph",
      });
      expect(readOnlyBreak.defaultPrevented).toBe(false);
    } finally {
      cleanup();
    }
  });
});
