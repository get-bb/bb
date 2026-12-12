// @vitest-environment jsdom

import type {
  ExperimentalComposerThreadLink,
  ExperimentalComposerThreadLinkTarget,
} from "@get-bb/plugin-sdk/app";
import { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promptEditorExtensions } from "./prompt-editor-extensions";
import {
  promptEditorContentFromValue,
  promptEditorInlineContentFromValue,
  promptEditorValueFromDoc,
} from "./prompt-editor-serialization";
import {
  cancelPromptMentionPaste,
  createPromptMentionPasteExtension,
  promptMentionPasteKey,
} from "./prompt-mention-paste";

const PERSONAL_PROJECT_ID = "proj_personal";
const origin = "https://brsbl.getbb.app";
const projectId = "proj_khiw2za95v";
const threadId = "thr_86mb5jjzi9";
const secondId = "thr_2222222222";
const url = `${origin}/projects/${projectId}/threads/${threadId}`;
const secondUrl = `${origin}/projects/${projectId}/threads/${secondId}`;
const editors: Editor[] = [];

type Resolution = ExperimentalComposerThreadLink;
type PasteOptions = Parameters<typeof createPromptMentionPasteExtension>[0];
type ResolveThreads = (
  threadIds: readonly string[],
  signal: AbortSignal,
) => Promise<readonly Resolution[]>;

function createDeferredPromise<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function parseLink(url: string): ExperimentalComposerThreadLinkTarget | null {
  const match =
    /^https:\/\/brsbl\.getbb\.app\/(?:projects\/(proj_\w+)\/)?threads\/(thr_\w+)\/?$/u.exec(
      url,
    );
  return match === null
    ? null
    : { threadId: match[2]!, projectId: match[1] ?? PERSONAL_PROJECT_ID };
}

function resolution(id = threadId, project = projectId): Resolution {
  return { threadId: id, projectId: project, label: `Thread ${id}` };
}

function createEditor({
  text = "",
  getCachedThread = () => null,
  resolveThreads = async () => [],
  projectLabel = () => null,
  sectionLabel = () => null,
}: Partial<Omit<PasteOptions, "resolveThreads">> & {
  text?: string;
  resolveThreads?: ResolveThreads;
} = {}) {
  const editor = new Editor({
    extensions: [
      ...promptEditorExtensions({ getPlaceholder: () => "" }),
      createPromptMentionPasteExtension({
        parseLink,
        getCachedThread,
        resolveThreads: async (threadIds, signal, onBatch) =>
          onBatch(await resolveThreads(threadIds, signal)),
        projectLabel,
        sectionLabel,
      }),
    ],
    content: promptEditorContentFromValue({ text, mentions: [] }),
  });
  editors.push(editor);
  return editor;
}

async function paste(editor: Editor, text: string, skip = false) {
  editor
    .chain()
    .insertContent(promptEditorInlineContentFromValue({ text, mentions: [] }))
    .setMeta("uiEvent", "paste")
    .setMeta(promptMentionPasteKey, { skip })
    .run();
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(0);
}

function value(editor: Editor) {
  return promptEditorValueFromDoc(editor.state.doc);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const editor of editors.splice(0)) {
    if (!editor.isDestroyed) editor.destroy();
  }
  vi.useRealTimers();
});

describe("pasted thread link conversion", () => {
  it.each([
    ["fragment", "", "#message"],
    ["query", "", "?view=x"],
    ["path", "", "/messages"],
    ["inline code", "`", "`"],
    ["authored link", "[", "](https://example.com)"],
  ])(
    "preserves a pending URL after surrounding edits create %s",
    async (_name, prefix, suffix) => {
      const pending = createDeferredPromise<Resolution[]>();
      const editor = createEditor({ resolveThreads: () => pending.promise });
      await paste(editor, url);
      editor.view.dispatch(editor.state.tr.insertText(suffix, 1 + url.length));
      if (prefix) editor.view.dispatch(editor.state.tr.insertText(prefix, 1));
      pending.resolve([resolution()]);
      await vi.advanceTimersByTimeAsync(0);
      expect(value(editor)).toEqual({
        text: `${prefix}${url}${suffix}`,
        mentions: [],
      });
    },
  );
  it("converts one paste atomically and replays exact URL and selection history", async () => {
    const pending = createDeferredPromise<Resolution[]>();
    const resolveThreads = vi.fn(
      (_ids: readonly string[], _signal: AbortSignal) => pending.promise,
    );
    const original = "Before selected after";
    const editor = createEditor({
      text: original,
      getCachedThread: (id) => (id === threadId ? resolution(id) : null),
      resolveThreads,
    });
    editor.commands.setTextSelection({ from: 8, to: 16 });
    const pasted = `😀 (${url}/), ${secondUrl} and ${url}. https://example.com`;
    await paste(editor, pasted);
    expect(value(editor)).toEqual({
      text: `Before ${pasted} after`,
      mentions: [],
    });
    expect(resolveThreads.mock.calls[0]?.[0]).toEqual([secondId]);

    pending.resolve([resolution(secondId)]);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
    const converted = value(editor);
    expect(converted.text).toBe(
      `Before 😀 (@thread:${threadId}), @thread:${secondId} and @thread:${threadId}. https://example.com after`,
    );
    expect(
      converted.mentions.map(({ from: _from, to: _to, ...mention }) => mention),
    ).toEqual([
      { kind: "thread", ...resolution() },
      { kind: "thread", ...resolution(secondId) },
      { kind: "thread", ...resolution() },
    ]);
    editor.commands.undo();
    expect(value(editor)).toEqual({
      text: `Before ${pasted} after`,
      mentions: [],
    });
    editor.commands.undo();
    expect(value(editor)).toEqual({ text: original, mentions: [] });
    expect(editor.state.selection.from).toBe(8);
    expect(editor.state.selection.to).toBe(16);
    editor.commands.redo();
    expect(value(editor).text).toBe(`Before ${pasted} after`);
    editor.commands.redo();
    expect(value(editor)).toEqual(converted);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
    expect(resolveThreads).toHaveBeenCalledTimes(1);

    editor.commands.insertContent(" typed");
    editor.commands.undo();
    expect(value(editor)).toEqual(converted);
    editor.commands.undo();
    expect(value(editor)).toEqual({
      text: `Before ${pasted} after`,
      mentions: [],
    });
  });

  it("maps boundary edits and the current caret while permanently excluding edited or removed occurrences", async () => {
    const pending = createDeferredPromise<Resolution[]>();
    const resolveThreads = vi.fn(
      (_ids: readonly string[], _signal: AbortSignal) => pending.promise,
    );
    const editor = createEditor({ resolveThreads });
    await paste(editor, `${url} and ${url} then ${url}`);
    editor.view.dispatch(editor.state.tr.insertText("📎 ", 1));
    editor.view.dispatch(editor.state.tr.insertText("!", 1 + 3 + url.length));

    const secondStart = editor.state.doc.textContent.indexOf(url, 4) + 1;
    const changedAt = secondStart + 10;
    const original = editor.state.doc.textBetween(changedAt, changedAt + 1);
    editor.view.dispatch(
      editor.state.tr.insertText("X", changedAt, changedAt + 1),
    );
    editor.view.dispatch(
      editor.state.tr.insertText(original, changedAt, changedAt + 1),
    );
    const thirdStart = editor.state.doc.textContent.lastIndexOf(url) + 1;
    editor.view.dispatch(
      editor.state.tr.delete(thirdStart, thirdStart + url.length),
    );
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);

    pending.resolve([resolution()]);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
    expect(value(editor).text).toBe(`📎 @thread:${threadId}! and ${url} then `);
    expect(value(editor).mentions).toHaveLength(1);
    expect(editor.state.selection.from).toBe(editor.state.doc.content.size - 1);
    expect(resolveThreads.mock.calls[0]?.[0]).toEqual([threadId]);
  });

  it.each(["undo", "cancel", "destroy"])(
    "aborts pending lookup on %s and ignores its late result",
    async (action) => {
      const pending = createDeferredPromise<Resolution[]>();
      const resolveThreads = vi.fn(
        (_ids: readonly string[], _signal: AbortSignal) => pending.promise,
      );
      const editor = createEditor({ resolveThreads });
      await paste(editor, url);
      const signal = resolveThreads.mock.calls[0]![1];
      if (action === "undo") editor.commands.undo();
      if (action === "cancel") {
        cancelPromptMentionPaste(editor);
        editor.commands.setContent(
          promptEditorContentFromValue({ text: url, mentions: [] }),
        );
      }
      if (action === "destroy") editor.destroy();
      const updates = vi.fn();
      editor.on("update", updates);
      expect(signal.aborted).toBe(true);

      pending.resolve([resolution()]);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(updates).not.toHaveBeenCalled();
      if (action !== "destroy") {
        expect(value(editor)).toEqual({
          text: action === "undo" ? "" : url,
          mentions: [],
        });
      }
    },
  );

  it("commits cached links once at the deadline without waiting for a stalled lookup", async () => {
    const cachedId = "thr_2222222223";
    const stalled = createDeferredPromise<Resolution[]>();
    const resolveThreads = vi.fn(
      (_ids: readonly string[], _signal: AbortSignal) => stalled.promise,
    );
    const editor = createEditor({
      getCachedThread: (id) => (id === cachedId ? resolution(id) : null),
      resolveThreads,
    });
    const pasted = [cachedId, secondId]
      .map((id) => `${origin}/projects/${projectId}/threads/${id}`)
      .join(" ");
    await paste(editor, pasted);
    expect(resolveThreads.mock.calls.map(([ids]) => ids)).toEqual([[secondId]]);
    expect(value(editor).mentions).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(value(editor).mentions).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    const converted = value(editor);
    expect(converted.mentions).toHaveLength(1);
    expect(converted.text.endsWith(`/threads/${secondId}`)).toBe(true);
    expect(resolveThreads.mock.calls[0]![1].aborted).toBe(true);

    stalled.resolve([resolution(secondId)]);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
    expect(value(editor)).toEqual(converted);
    editor.commands.undo();
    expect(value(editor)).toEqual({ text: pasted, mentions: [] });
  });

  it("requires a matching project and verifies projectless routes without converting missing targets", async () => {
    const personalId = "thr_3333333333";
    const wrongProjectlessId = "thr_4444444444";
    const absentId = "thr_5555555555";
    const mismatched = url;
    const personal = `${origin}/threads/${personalId}`;
    const wrongProjectless = `${origin}/threads/${wrongProjectlessId}`;
    const missing = `${origin}/projects/${projectId}/threads/${absentId}`;
    const editor = createEditor({
      resolveThreads: async () => [
        resolution(threadId, "proj_2222222222"),
        { ...resolution(personalId, PERSONAL_PROJECT_ID), label: " " },
        resolution(wrongProjectlessId),
      ],
    });
    await paste(
      editor,
      [mismatched, personal, wrongProjectless, missing].join(" "),
    );
    expect(value(editor)).toEqual({
      text: `${mismatched} @thread:${personalId} ${wrongProjectless} ${missing}`,
      mentions: [
        {
          from: mismatched.length + 1,
          to: mismatched.length + 1 + `@thread:${personalId}`.length,
          kind: "thread",
          threadId: personalId,
          projectId: PERSONAL_PROJECT_ID,
          label: personalId,
        },
      ],
    });
  });

  it("leaves failed lookups sendable without retrying", async () => {
    const resolveThreads = vi.fn(async () => {
      throw new Error("offline");
    });
    const editor = createEditor({ resolveThreads });
    await paste(editor, url);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(value(editor)).toEqual({ text: url, mentions: [] });
    editor.commands.insertContent(" later");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(value(editor)).toEqual({ text: `${url} later`, mentions: [] });
    expect(resolveThreads).toHaveBeenCalledTimes(1);
  });

  it("only converts newly pasted text and honors explicit plain-text paste", async () => {
    const resolveThreads = vi.fn(async () => [resolution()]);
    const editor = createEditor({ text: url, resolveThreads });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    await paste(editor, " copied ");
    await paste(editor, url, true);
    editor.commands.insertContent(` programmatic ${url}`);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
    expect(value(editor)).toEqual({
      text: `${url} copied ${url} programmatic ${url}`,
      mentions: [],
    });
    expect(resolveThreads).not.toHaveBeenCalled();

    await paste(editor, ` fresh ${url}`);
    expect(value(editor).text).toBe(
      `${url} copied ${url} programmatic ${url} fresh @thread:${threadId}`,
    );
    expect(value(editor).mentions).toHaveLength(1);
  });

  it("preserves pasted mention atoms and maps a following URL to its document position", async () => {
    const resolveThreads = vi.fn(async (_ids: readonly string[]) => [
      resolution(),
    ]);
    const editor = createEditor({ resolveThreads });
    const copiedToken = `@thread:${secondId}`;
    editor
      .chain()
      .insertContent(
        promptEditorInlineContentFromValue({
          text: `${copiedToken} ${url}`,
          mentions: [
            {
              from: 0,
              to: copiedToken.length,
              kind: "thread",
              ...resolution(secondId),
            },
          ],
        }),
      )
      .setMeta("uiEvent", "paste")
      .run();
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
    expect(value(editor).text).toBe(`${copiedToken} @thread:${threadId}`);
    expect(
      value(editor).mentions.map(
        ({ from: _from, to: _to, ...mention }) => mention,
      ),
    ).toEqual([
      { kind: "thread", ...resolution(secondId) },
      { kind: "thread", ...resolution() },
    ]);
    expect(resolveThreads.mock.calls[0]?.[0]).toEqual([threadId]);
  });

  it("leaves a URL literal when pasted into an existing blockquote", async () => {
    const resolveThreads = vi.fn(async () => [resolution()]);
    const editor = createEditor({ resolveThreads });
    editor.commands.setBlockquote();
    await paste(editor, url);
    expect(value(editor).mentions).toHaveLength(0);
    expect(value(editor).text).toContain(url);
    expect(resolveThreads).not.toHaveBeenCalled();
  });
});

describe("pasted mention text conversion", () => {
  const sectionId = "sec_k2m3n4p5q6";
  const projectLabel = (id: string) =>
    id === projectId
      ? "Application"
      : id === PERSONAL_PROJECT_ID
        ? "Personal"
        : null;
  const sectionLabel = (id: string) => (id === sectionId ? "Inbox" : null);

  function mentionsOf(editor: Editor) {
    const { text, mentions } = value(editor);
    return mentions.map(({ from, to, ...mention }) => ({
      text: text.slice(from, to),
      ...mention,
    }));
  }

  it("turns every bb form into a pill and keeps the pasted text as its serialization", async () => {
    const resolveThreads = vi.fn(async (ids: readonly string[]) =>
      ids.map((id) => resolution(id)),
    );
    const editor = createEditor({ resolveThreads, projectLabel, sectionLabel });
    const pasted = `Ask @thread:${threadId}#msg=4, @thr_2222222222 and ${secondId} in @project:${projectId} / @proj_personal under @section:${sectionId}.`;
    await paste(editor, pasted);

    expect(value(editor).text).toBe(pasted);
    expect(mentionsOf(editor)).toEqual([
      {
        text: `@thread:${threadId}#msg=4`,
        kind: "thread",
        ...resolution(threadId),
      },
      { text: "@thr_2222222222", kind: "thread", ...resolution(secondId) },
      { text: secondId, kind: "thread", ...resolution(secondId) },
      {
        text: `@project:${projectId}`,
        kind: "project",
        projectId,
        label: "Application",
      },
      {
        text: "@proj_personal",
        kind: "project",
        projectId: PERSONAL_PROJECT_ID,
        label: "Personal",
      },
      {
        text: `@section:${sectionId}`,
        kind: "section",
        sectionId,
        label: "Inbox",
      },
    ]);
    expect(resolveThreads).toHaveBeenCalledTimes(1);
    expect(resolveThreads.mock.calls[0]?.[0]).toEqual([threadId, secondId]);
  });

  it("looks thread URLs and thread mentions up in one batch and leaves unknown or deleted targets as text", async () => {
    const deletedId = "thr_3333333333";
    const resolveThreads = vi.fn(async (_ids: readonly string[]) => [
      resolution(threadId),
    ]);
    const editor = createEditor({
      getCachedThread: (id) => (id === secondId ? resolution(id) : null),
      resolveThreads,
      projectLabel,
      sectionLabel,
    });
    const pasted = `${url} @thread:${secondId} @thread:${deletedId} @project:proj_2222222222 @section:sec_2222222222 @thread:${threadId}`;
    await paste(editor, pasted);

    expect(resolveThreads.mock.calls.map(([ids]) => ids)).toEqual([
      [threadId, deletedId],
    ]);
    expect(value(editor).text).toBe(
      `@thread:${threadId} @thread:${secondId} @thread:${deletedId} @project:proj_2222222222 @section:sec_2222222222 @thread:${threadId}`,
    );
    expect(mentionsOf(editor).map(({ text }) => text)).toEqual([
      `@thread:${threadId}`,
      `@thread:${secondId}`,
      `@thread:${threadId}`,
    ]);
  });

  it("keeps code, quotes and emails literal", async () => {
    const resolveThreads = vi.fn(async (ids: readonly string[]) =>
      ids.map((id) => resolution(id)),
    );
    const editor = createEditor({ resolveThreads, projectLabel, sectionLabel });
    const pasted = `\`@thread:${threadId}\` me@thr_2222222222.dev @types/node @project:${projectId}`;
    await paste(editor, pasted);

    expect(value(editor).text).toBe(pasted);
    expect(mentionsOf(editor).map(({ text }) => text)).toEqual([
      `@project:${projectId}`,
    ]);
    expect(resolveThreads).not.toHaveBeenCalled();
  });

  it("does nothing for paste without formatting", async () => {
    const resolveThreads = vi.fn(async () => [resolution()]);
    const editor = createEditor({ resolveThreads, projectLabel, sectionLabel });
    const pasted = `@thread:${threadId} @project:${projectId} @section:${sectionId}`;
    await paste(editor, pasted, true);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(value(editor)).toEqual({ text: pasted, mentions: [] });
    expect(resolveThreads).not.toHaveBeenCalled();
  });

  it("undoes the conversion in one step, back to the pasted text", async () => {
    const editor = createEditor({
      text: "Start ",
      resolveThreads: async () => [resolution()],
      projectLabel,
      sectionLabel,
    });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    const pasted = `@thread:${threadId} and @project:${projectId}`;
    await paste(editor, pasted);
    expect(mentionsOf(editor)).toHaveLength(2);

    editor.commands.undo();
    expect(value(editor)).toEqual({ text: `Start ${pasted}`, mentions: [] });
    editor.commands.undo();
    expect(value(editor)).toEqual({ text: "Start ", mentions: [] });
  });

  it("converts a mention pasted against punctuation but leaves text that was already there", async () => {
    const resolveThreads = vi.fn(async (ids: readonly string[]) =>
      ids.map((id) => resolution(id)),
    );
    const editor = createEditor({
      text: `@thread:${secondId} see.`,
      resolveThreads,
      projectLabel,
      sectionLabel,
    });
    editor.commands.setTextSelection(editor.state.doc.content.size - 2);
    await paste(editor, ` @thread:${threadId}`);

    expect(value(editor).text).toBe(
      `@thread:${secondId} see @thread:${threadId}.`,
    );
    expect(mentionsOf(editor).map(({ text }) => text)).toEqual([
      `@thread:${threadId}`,
    ]);
    expect(resolveThreads.mock.calls.map(([ids]) => ids)).toEqual([[threadId]]);
  });

  it("leaves a mention the user edits before the lookup lands", async () => {
    const pending = createDeferredPromise<Resolution[]>();
    const editor = createEditor({
      resolveThreads: () => pending.promise,
      projectLabel,
      sectionLabel,
    });
    await paste(editor, `@thread:${threadId} @project:${projectId}`);
    editor.view.dispatch(editor.state.tr.insertText("x", 10));
    pending.resolve([resolution()]);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);

    expect(value(editor).text).toBe(
      `@thread:txhr_86mb5jjzi9 @project:${projectId}`,
    );
    expect(mentionsOf(editor).map(({ text }) => text)).toEqual([
      `@project:${projectId}`,
    ]);
  });

  it("converts project and section mentions without a thread lookup", async () => {
    const resolveThreads = vi.fn(async () => []);
    const editor = createEditor({ resolveThreads, projectLabel, sectionLabel });
    await paste(editor, `@project:${projectId} @section:${sectionId}`);

    expect(mentionsOf(editor).map(({ kind }) => kind)).toEqual([
      "project",
      "section",
    ]);
    expect(resolveThreads).not.toHaveBeenCalled();
  });
});
