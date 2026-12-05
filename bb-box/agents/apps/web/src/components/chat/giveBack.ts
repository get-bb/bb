// agents: a message that was not sent goes back into the composer it was taken from, always,
// and nothing written there since is lost: the message comes first, then what is there now.
// Every way a message can fail to go uses this one rule: a send that waited and was cancelled
// (sendWhenFree), a send the server refused, whether it waited or not, and a plan's follow-up the
// server refused.
import type { ReviewCommentContext } from "~/reviewCommentContext";
import type { TerminalContextDraft } from "~/lib/terminalContext";
import type { ThreadContextRecord } from "@bb-box/agents-shared/types";
import {
  useComposerDraftStore,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type ComposerThreadTarget,
} from "~/composerDraftStore";

import { wordsGivenBack } from "./sendWhenFree";

/** What a message that was not sent puts back: what it was taken from the composer with. */
export type GivenBack = {
  readonly prompt: string;
  readonly images: ReadonlyArray<ComposerImageAttachment>;
  readonly files: ReadonlyArray<ComposerFileAttachment>;
  readonly terminalContexts: ReadonlyArray<TerminalContextDraft>;
  readonly reviewComments: ReadonlyArray<ReviewCommentContext>;
  readonly threadContexts: ReadonlyArray<ThreadContextRecord>;
};

/**
 * Put messages that were not sent back into `target`'s composer: their words first, in order,
 * then whatever was written since, a blank line between each; their attachments and contexts
 * with what is there now. Returns the composer's words after, as the store has them.
 */
export function giveBackToComposer(
  target: ComposerThreadTarget,
  given: ReadonlyArray<GivenBack>,
): string {
  const store = useComposerDraftStore.getState();
  const now = store.getComposerDraft(target);
  const prompt = wordsGivenBack(
    given.map((one) => one.prompt),
    now?.prompt ?? "",
  );
  if (given.length === 0) return prompt;
  store.setPrompt(target, prompt);
  store.addImages(
    target,
    given.flatMap((one) => one.images),
  );
  store.addFiles(
    target,
    given.flatMap((one) => one.files),
  );
  store.setTerminalContexts(target, [
    ...given.flatMap((one) => one.terminalContexts),
    ...(now?.terminalContexts ?? []),
  ]);
  store.setReviewComments(target, [
    ...given.flatMap((one) => one.reviewComments),
    ...(now?.reviewComments ?? []),
  ]);
  store.setThreadContexts(target, [
    ...given.flatMap((one) => one.threadContexts),
    ...(now?.threadContexts ?? []),
  ]);
  // The store keeps a chip's reference in the words, so the words are read back from it.
  return (
    useComposerDraftStore.getState().getComposerDraft(target)?.prompt ?? prompt
  );
}
