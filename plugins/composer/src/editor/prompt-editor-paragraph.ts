import { commands, type Editor } from "@tiptap/core";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { dispatchPromptEditorTransaction } from "./prompt-editor-transaction";

interface SplitBlockEditorContext {
  extensionManager: {
    attributes: Editor["extensionManager"]["attributes"];
  };
}

export function createPromptParagraphNewlineTransaction(args: {
  state: EditorState;
  editor: SplitBlockEditorContext;
}): Transaction | null {
  const { selection } = args.state;
  if (!selection.empty) return null;

  const { $from } = selection;
  if ($from.depth !== 1 || $from.parent.type.name !== "paragraph") {
    return null;
  }

  const transaction = args.state.tr;
  const didSplit = commands.splitBlock({ keepMarks: false })({
    state: args.state,
    tr: transaction,
    dispatch: () => {},
    editor: args.editor as Editor,
    commands: null as never,
    can: null as never,
    chain: null as never,
    view: null as never,
  });

  return didSplit && transaction.docChanged ? transaction : null;
}

export function applyPromptParagraphNewline(editor: Editor): boolean {
  return dispatchPromptEditorTransaction(
    editor,
    createPromptParagraphNewlineTransaction({ state: editor.state, editor }),
  );
}

export function continuePromptNumberedList(editor: Editor): boolean {
  const { state } = editor;
  const { selection } = state;
  const { $from } = selection;
  if (
    !selection.empty ||
    $from.depth !== 1 ||
    $from.parent.type.name !== "paragraph" ||
    $from.parentOffset !== $from.parent.content.size
  ) {
    return false;
  }

  const text = $from.parent.textBetween(0, $from.parentOffset, "\n", (node) =>
    node.type.name === "hardBreak" ? "\n" : "\uFFFC",
  );
  const line = text.slice(text.lastIndexOf("\n") + 1);
  const marker = /^( {0,3})([0-9]{1,9})\.(?:([ \t]+)(.*))?$/u.exec(line);
  if (!marker) return false;

  const [, indent, ordinal, spacing, body] = marker;
  if (!spacing && ordinal !== "1") return false;
  if (spacing && !body?.trim()) {
    return dispatchPromptEditorTransaction(
      editor,
      state.tr.delete($from.pos - line.length, $from.pos),
    );
  }

  const transaction = createPromptParagraphNewlineTransaction({
    state,
    editor,
  });
  return dispatchPromptEditorTransaction(
    editor,
    transaction?.insertText(`${indent}${Number(ordinal) + 1}. `) ?? null,
  );
}
