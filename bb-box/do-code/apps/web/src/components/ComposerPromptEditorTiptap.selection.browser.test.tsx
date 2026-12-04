import { userEvent } from "vite-plus/test/browser";
import type { Editor } from "@tiptap/core";
import { createRef, useState } from "react";
import { expect, it } from "vite-plus/test";

import { act, render } from "../../test/render";

import { serializeEditorDoc } from "~/composer-rich-text-doc";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "./ComposerPromptEditor";

let showPlaceholder: (placeholder: string) => void = () => {};

function Composer({ value }: { value: string }) {
  const [prompt, setPrompt] = useState({ value, cursor: value.length });
  const [placeholder, setPlaceholder] = useState("Ask anything");
  showPlaceholder = setPlaceholder;
  return (
    <ComposerPromptEditor
      editorRef={createRef<ComposerPromptEditorHandle>()}
      value={prompt.value}
      cursor={prompt.cursor}
      richTextEnabled
      contextRecords={new Map()}
      skills={[]}
      disabled={false}
      placeholder={placeholder}
      onChange={(...args) => setPrompt({ value: args[0], cursor: args[1] })}
      onPaste={() => {}}
    />
  );
}

function editorIn(container: HTMLElement) {
  const element = container.querySelector<HTMLElement & { editor: Editor }>(
    ".tiptap",
  );
  if (!element) throw new Error("Composer did not mount");
  return element.editor;
}

// The browser tells the editor of a selection it made on the next `selectionchange`, a task
// later. A thread's composer is drawn again in that time when its thread comes in after a
// reload (its placeholder becomes "Ask for a follow-up"), and new attributes on the editor have
// ProseMirror write its own selection back into the page: the one the browser just made, by a
// drag, a double-click, or a select-all, was lost, and a Delete then took out nothing (K25 c).
it("keeps a selection the browser just made when the composer is drawn again before reading it", async () => {
  await using screen = await render(
    <Composer value="Typed just before a reload" />,
  );
  const editor = editorIn(screen.container);
  expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 1);

  await act(() => {
    const element = editor.view.dom;
    element.focus();
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    showPlaceholder("Ask for a follow-up");
  });
  expect(editor.view.dom.getAttribute("aria-placeholder")).toBe(
    "Ask for a follow-up",
  );
  expect(window.getSelection()!.toString()).toBe("Typed just before a reload");

  await userEvent.keyboard("{Delete}");
  await expect.poll(() => serializeEditorDoc(editor.state.doc).value).toBe("");
});
