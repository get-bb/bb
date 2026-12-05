// agents: a draft kept elsewhere is heard while the person types in another (K25). What the page
// keeps of another tab's, or of the page left a moment ago (a reload's last words, sent as it
// went, can land after the next page's first read), reaches the store as a `storage` event, and
// the store reads its drafts again. The person's own change of a moment ago, still in the
// store's wait before it is written, stands; and the draft heard is not written over with the
// store's older copy of it.
import { frameStorage } from "@bb-box/agents-client/frameStorage";
import { describe, expect, it } from "vite-plus/test";

import { COMPOSER_DRAFT_KEY_PREFIX } from "./composerDraftKeeping";
import { DraftId, useComposerDraftStore } from "./composerDraftStore";

const mine = DraftId.make("draft-heard-mine");
const theirs = DraftId.make("draft-heard-theirs");
const keyOf = (draftId: DraftId) => `${COMPOSER_DRAFT_KEY_PREFIX}${draftId}`;
const promptOf = (draftId: DraftId) =>
  useComposerDraftStore.getState().draftsByThreadKey[draftId]?.prompt;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Longer than the store's wait before it writes (300 ms). */
const WRITTEN_MS = 400;

describe("A draft heard from elsewhere while the person types", () => {
  it("leaves what the person typed a moment ago, and is not written over", async () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(theirs, "Before");
    store.setPrompt(mine, "Mine");
    await wait(WRITTEN_MS);
    expect(frameStorage.getItem(keyOf(theirs))).toContain('"prompt":"Before"');

    // Typed here, in the store's wait.
    store.setPrompt(mine, "Mine, typed just now");
    // The other draft, changed elsewhere, comes in as kept.ts says it.
    const heard = frameStorage
      .getItem(keyOf(theirs))!
      .replace('"Before"', '"After"');
    frameStorage.setItem(keyOf(theirs), heard);
    window.dispatchEvent(
      new StorageEvent("storage", { key: keyOf(theirs), newValue: heard }),
    );
    await wait(0);
    expect([promptOf(mine), promptOf(theirs)]).toEqual([
      "Mine, typed just now",
      "After",
    ]);

    await wait(WRITTEN_MS);
    expect([promptOf(mine), promptOf(theirs)]).toEqual([
      "Mine, typed just now",
      "After",
    ]);
    expect(frameStorage.getItem(keyOf(mine))).toContain(
      '"prompt":"Mine, typed just now"',
    );
    expect(frameStorage.getItem(keyOf(theirs))).toContain('"prompt":"After"');

    store.clearComposerContent(mine);
    store.clearComposerContent(theirs);
  });
});
