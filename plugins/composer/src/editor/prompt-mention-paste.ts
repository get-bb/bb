import type { ExperimentalComposerThreadLink } from "@get-bb/plugin-sdk/app";
import { Extension, getChangedRanges, type Editor } from "@tiptap/core";
import { closeHistory, isHistoryTransaction } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import {
  findPastedMentionCandidates,
  type PastedMention,
  type PastedSpan,
  type ThreadLinkParser,
} from "../mentions/pasted-mention-candidates";
import {
  promptEditorSerializationFromDoc,
  type PromptEditorMentionAttrs,
} from "./prompt-editor-serialization";

interface PromptMentionPasteOptions {
  parseLink: ThreadLinkParser;
  getCachedThread: (threadId: string) => ExperimentalComposerThreadLink | null;
  resolveThreads: (
    threadIds: readonly string[],
    signal: AbortSignal,
    onBatch: (threads: readonly ExperimentalComposerThreadLink[]) => void,
  ) => Promise<void>;
  projectLabel: (projectId: string) => string | null;
  sectionLabel: (sectionId: string) => string | null;
}

interface PendingPaste {
  occurrences: PastedSpan[];
  controller: AbortController;
}

interface PasteMetadata {
  skip?: boolean;
  cancel?: boolean;
  converted?: boolean;
  literalIndexes?: number[];
}

type FindMentions = (args: {
  text: string;
  parseLink: ThreadLinkParser;
}) => PastedMention[];

export const promptMentionPasteKey = new PluginKey("promptMentionPaste");

function pasteMetadata(transaction: Transaction): PasteMetadata {
  return transaction.getMeta(promptMentionPasteKey) ?? {};
}

export function cancelPromptMentionPaste(editor: Editor): void {
  if (editor.isDestroyed) return;
  editor.view.dispatch(
    editor.state.tr.setMeta(promptMentionPasteKey, { cancel: true }),
  );
}

function threadIdOf({ target }: PastedMention): string | null {
  return target.kind === "thread" || target.kind === "threadLink"
    ? target.threadId
    : null;
}

function mentionNodeAttributes(
  occurrence: PastedMention,
  threads: ReadonlyMap<string, ExperimentalComposerThreadLink>,
  options: PromptMentionPasteOptions,
): PromptEditorMentionAttrs | null {
  const { target } = occurrence;
  switch (target.kind) {
    case "threadLink":
    case "thread": {
      const thread = threads.get(target.threadId);
      if (
        !thread ||
        (target.kind === "threadLink" && target.projectId !== thread.projectId)
      )
        return null;
      return {
        mention: {
          kind: "thread",
          threadId: thread.threadId,
          projectId: thread.projectId,
          label: thread.label.trim() || thread.threadId,
        },
        serializedText:
          target.kind === "threadLink"
            ? `@thread:${thread.threadId}`
            : occurrence.text,
      };
    }
    case "project": {
      const label = options.projectLabel(target.projectId);
      return label === null
        ? null
        : {
            mention: { kind: "project", projectId: target.projectId, label },
            serializedText: occurrence.text,
          };
    }
    case "section": {
      const label = options.sectionLabel(target.sectionId);
      return label === null
        ? null
        : {
            mention: { kind: "section", sectionId: target.sectionId, label },
            serializedText: occurrence.text,
          };
    }
  }
}

function isConvertibleText(
  doc: ProseMirrorNode,
  occurrence: PastedSpan,
): boolean {
  if (doc.textBetween(occurrence.from, occurrence.to) !== occurrence.text) {
    return false;
  }
  let convertible = true;
  doc.nodesBetween(occurrence.from, occurrence.to, (node) => {
    if (node.type.name === "mention" || node.type.name === "blockquote") {
      convertible = false;
      return false;
    }
    return convertible;
  });
  return convertible;
}

function documentSpans<Span extends PastedSpan>(
  doc: ProseMirrorNode,
  find: (text: string) => Span[],
): Span[] {
  const { text, offsetMapping } = promptEditorSerializationFromDoc(doc);
  return find(text).flatMap((mention) => {
    const first = offsetMapping.find(
      (segment) =>
        segment.kind === "text" &&
        segment.textFrom <= mention.from &&
        segment.textTo > mention.from,
    );
    const last = offsetMapping.find(
      (segment) =>
        segment.kind === "text" &&
        segment.textFrom < mention.to &&
        segment.textTo >= mention.to,
    );
    if (!first || !last) return [];
    const occurrence = {
      ...mention,
      from: first.docFrom + mention.from - first.textFrom,
      to: last.docFrom + mention.to - last.textFrom,
    };
    return occurrence.to - occurrence.from === mention.text.length
      ? [occurrence]
      : [];
  });
}

function pastedOccurrences(
  transaction: Transaction,
  parseLink: ThreadLinkParser,
  literalIndexes: number[],
): PastedSpan[] {
  const inserted = getChangedRanges(transaction).map(
    ({ newRange }) => newRange,
  );
  return documentSpans(transaction.doc, (text) =>
    findPastedMentionCandidates({ text, parseLink }),
  )
    .flatMap((span) => {
      const range = inserted.find(
        (candidate) => span.from < candidate.to && span.to > candidate.from,
      );
      if (!range) return [];
      const from = Math.max(span.from, range.from);
      const to = Math.min(span.to, range.to);
      return [
        {
          from,
          to,
          text: span.text.slice(from - span.from, to - span.from),
        },
      ];
    })
    .filter(
      (span, index) =>
        !literalIndexes.includes(index) &&
        isConvertibleText(transaction.doc, span),
    );
}

function eligibleOccurrences(
  doc: ProseMirrorNode,
  paste: PendingPaste,
  parseLink: ThreadLinkParser,
  findMentions: FindMentions,
): PastedMention[] {
  return documentSpans(doc, (text) => findMentions({ text, parseLink })).filter(
    (mention) =>
      paste.occurrences.some(
        (occurrence) =>
          mention.from >= occurrence.from && mention.to <= occurrence.to,
      ),
  );
}

function mapOccurrence(
  occurrence: PastedSpan,
  transaction: Transaction,
): PastedSpan | null {
  let { from, to } = occurrence;
  for (const map of transaction.mapping.maps) {
    let changed = false;
    map.forEach((start, end) => {
      if (
        start === end ? start > from && start < to : start < to && end > from
      ) {
        changed = true;
      }
    });
    if (changed) return null;
    from = map.map(from, 1);
    to = map.map(to, -1);
  }
  return from < to ? { ...occurrence, from, to } : null;
}

export function createPromptMentionPasteExtension(
  options: PromptMentionPasteOptions,
) {
  const pending = new Set<PendingPaste>();
  const cancel = (paste: PendingPaste) => {
    pending.delete(paste);
    paste.controller.abort();
  };

  const resolve = async (editor: Editor, paste: PendingPaste) => {
    const { signal } = paste.controller;
    const resolved = new Map<string, ExperimentalComposerThreadLink>();
    let findMentions: FindMentions | undefined;
    const finish = () => {
      if (!pending.has(paste)) return;
      cancel(paste);
      if (editor.isDestroyed || !findMentions) return;
      const eligible = eligibleOccurrences(
        editor.state.doc,
        paste,
        options.parseLink,
        findMentions,
      );
      const transaction = editor.state.tr;
      for (const occurrence of eligible.reverse()) {
        const attributes = mentionNodeAttributes(occurrence, resolved, options);
        if (!attributes || !isConvertibleText(transaction.doc, occurrence))
          continue;
        transaction.replaceWith(
          occurrence.from,
          occurrence.to,
          editor.schema.nodes.mention!.create(attributes, null),
        );
      }
      if (transaction.docChanged) {
        editor.view.dispatch(
          closeHistory(transaction).setMeta(promptMentionPasteKey, {
            converted: true,
          }),
        );
      }
    };
    const timeout = setTimeout(finish, 2_000);
    signal.addEventListener("abort", () => clearTimeout(timeout), {
      once: true,
    });
    try {
      findMentions = (await import("../mentions/pasted-mentions"))
        .findPastedMentions;
      if (signal.aborted) return;
      const missing: string[] = [];
      for (const id of new Set(
        eligibleOccurrences(
          editor.state.doc,
          paste,
          options.parseLink,
          findMentions,
        ).flatMap((occurrence) => threadIdOf(occurrence) ?? []),
      )) {
        const cached = options.getCachedThread(id);
        if (cached?.threadId === id) resolved.set(id, cached);
        else missing.push(id);
      }
      if (missing.length > 0) {
        await options.resolveThreads(missing, signal, (threads) => {
          for (const thread of threads) resolved.set(thread.threadId, thread);
        });
      }
    } catch {
      return;
    } finally {
      finish();
    }
  };

  return Extension.create({
    name: "promptMentionPaste",
    priority: 50,
    onTransaction({ editor, transaction, appendedTransactions }) {
      const added: PendingPaste[] = [];
      for (const current of [transaction, ...appendedTransactions]) {
        const metadata = pasteMetadata(current);
        for (const paste of pending) {
          paste.occurrences =
            metadata.cancel || isHistoryTransaction(current)
              ? []
              : paste.occurrences.flatMap((occurrence) => {
                  const mapped = mapOccurrence(occurrence, current);
                  return mapped ? [mapped] : [];
                });
          if (paste.occurrences.length === 0) cancel(paste);
        }
        if (
          current.docChanged &&
          current.getMeta("uiEvent") === "paste" &&
          !metadata.skip
        ) {
          const occurrences = pastedOccurrences(
            current,
            options.parseLink,
            metadata.literalIndexes ?? [],
          );
          if (occurrences.length === 0) continue;
          const paste = { occurrences, controller: new AbortController() };
          pending.add(paste);
          added.push(paste);
        }
      }
      for (const paste of added) {
        if (pending.has(paste)) void resolve(editor, paste);
      }
    },
    onDestroy() {
      for (const paste of pending) cancel(paste);
    },
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: promptMentionPasteKey,
          filterTransaction(transaction) {
            if (
              transaction.docChanged &&
              transaction.getMeta("uiEvent") === "paste" &&
              !pasteMetadata(transaction).skip
            )
              closeHistory(transaction);
            return true;
          },
          appendTransaction(transactions, _oldState, newState) {
            return transactions.some((transaction) => {
              const metadata = pasteMetadata(transaction);
              return (
                transaction.docChanged &&
                !isHistoryTransaction(transaction) &&
                ((transaction.getMeta("uiEvent") === "paste" &&
                  !metadata.skip) ||
                  metadata.converted)
              );
            })
              ? closeHistory(newState.tr).setMeta("addToHistory", false)
              : null;
          },
        }),
      ];
    },
  });
}
