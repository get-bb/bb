// @vitest-environment jsdom

import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { promptEditorExtensions } from "./prompt-editor-extensions";

vi.hoisted(() => {
  Object.defineProperty(navigator, "vendor", {
    configurable: true,
    value: "Apple Computer, Inc.",
  });
});

const editors: Editor[] = [];

afterEach(() => {
  for (const editor of editors.splice(0)) {
    const mount = editor.view.dom.parentElement;
    editor.destroy();
    mount?.remove();
  }
});

function createEditor(
  text: string,
  onKeyDown: (editor: Editor, event: KeyboardEvent) => boolean = () => false,
): Editor {
  const mount = document.body.appendChild(document.createElement("div"));
  const editor: Editor = new Editor({
    element: mount,
    extensions: promptEditorExtensions({ getPlaceholder: () => "" }),
    editorProps: {
      handleDOMEvents: {
        keydown: (_view, event) => onKeyDown(editor, event),
      },
    },
    content: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    },
  });
  editors.push(editor);
  editor.commands.focus("end");
  return editor;
}

function paragraphs(editor: Editor): string[] {
  return editor.state.doc.children.map((node) => node.textContent);
}

function openWebKitTypingCommand(editor: Editor) {
  const root = editor.view.dom;
  const firstText = root.querySelector("p")?.firstChild;
  if (!(firstText instanceof Text)) throw new Error("Missing text node");
  let target: Text | HTMLParagraphElement = firstText;

  async function apply(
    inputType: string,
    data: string | null,
    write: () => Text | HTMLParagraphElement,
  ) {
    if (!root.contains(target)) return;
    const init = { inputType, data, bubbles: true };
    const proceed = root.dispatchEvent(
      new InputEvent("beforeinput", { ...init, cancelable: true }),
    );
    if (!proceed) return;
    target = write();
    root.dispatchEvent(new InputEvent("input", init));
    await Promise.resolve();
  }

  return {
    insertText(text: string) {
      return apply("insertText", text, () => {
        let node: Text;
        if (target instanceof Text) {
          node = target;
          node.appendData(text);
        } else {
          node = document.createTextNode(text);
          target.replaceChildren(node);
        }
        document.getSelection()?.collapse(node, node.length);
        return node;
      });
    },
    insertParagraph() {
      return apply("insertParagraph", null, () => {
        const block = target instanceof Text ? target.parentElement : target;
        if (!block) throw new Error("Missing block");
        const paragraph = document.createElement("p");
        paragraph.append(document.createElement("br"));
        block.after(paragraph);
        document.getSelection()?.collapse(paragraph, 0);
        return paragraph;
      });
    },
  };
}

function nextTask() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function insertTwoParagraphs(editor: Editor) {
  const command = openWebKitTypingCommand(editor);
  await command.insertText("One.");
  await command.insertParagraph();
  await command.insertParagraph();
  await command.insertText("Two.");
}

describe("PromptNativeLineBreakExtension", () => {
  it("keeps every paragraph of a multi-line insertText into existing text", async () => {
    const editor = createEditor("Hi. ");

    await insertTwoParagraphs(editor);
    await nextTask();

    const expected = ["Hi. One.", "", "Two."];
    expect(paragraphs(editor)).toEqual(expected);
    expect(
      Array.from(editor.view.dom.children, (node) => node.textContent),
    ).toEqual(expected);
  });

  it("reads the inserted paragraphs before a paste in the same task", async () => {
    const editor = createEditor("Hi. ");

    await insertTwoParagraphs(editor);
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: {
        getData: (type: string) => (type === "text/plain" ? " PASTE" : ""),
      },
    });
    editor.view.dom.dispatchEvent(paste);

    expect(paragraphs(editor)).toEqual(["Hi. One.", "", "Two. PASTE"]);
  });

  it("reads the inserted paragraphs before editor keydown handlers", async () => {
    let seen: string[] = [];
    const editor = createEditor("Hi. ", (current) => {
      seen = paragraphs(current);
      return false;
    });

    await insertTwoParagraphs(editor);
    editor.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );

    expect(seen).toEqual(["Hi. One.", "", "Two."]);
  });

  it.each(["keydown", "pointerdown", "click"])(
    "reads the inserted paragraphs on a %s outside the editor",
    async (type) => {
      const editor = createEditor("Hi. ");

      await insertTwoParagraphs(editor);
      document.body.dispatchEvent(new Event(type, { bubbles: true }));

      expect(paragraphs(editor)).toEqual(["Hi. One.", "", "Two."]);
    },
  );

  it("still defers a native line break after a handled Enter key", async () => {
    const editor = createEditor(
      "Hi.",
      (_current, event) => event.key === "Enter",
    );

    editor.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
    await nextTask();
    const command = openWebKitTypingCommand(editor);
    await command.insertParagraph();
    await command.insertText("Two.");
    await nextTask();

    expect(paragraphs(editor)).toEqual(["Hi.", "Two."]);
  });
});
