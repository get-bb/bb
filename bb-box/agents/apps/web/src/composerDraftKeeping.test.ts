import { frameStorage } from "@bb-box/agents-client/frameStorage";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  COMPOSER_DRAFT_KEY_PREFIX,
  composerDraftStorage,
  keptComposerDrafts,
} from "./composerDraftKeeping";

const NAME = "agents:composer-drafts:v1";
const picture = {
  id: "p1",
  name: "a.png",
  mimeType: "image/png",
  sizeBytes: 4,
  dataUrl: "x",
};
const value = {
  state: {
    draftsByThreadKey: {
      t1: { prompt: "One", attachments: [picture] },
      t2: { prompt: "Two", attachments: [] },
    },
    stickyModel: null,
  },
  version: 10,
};

// Taken out by the store's own `removeItem`, which forgets what it read and wrote too: a draft
// it wrote is not written again unchanged (K25).
afterEach(() => {
  composerDraftStorage.removeItem(NAME);
  frameStorage.clear();
});

describe("composerDraftStorage", () => {
  it("keeps each draft's words under a key of its own, and the rest without them", () => {
    composerDraftStorage.setItem(NAME, JSON.stringify(value));
    expect(
      JSON.parse(frameStorage.getItem(`${COMPOSER_DRAFT_KEY_PREFIX}t1`)!),
    ).toEqual({
      prompt: "One",
      attachments: [],
    });
    expect(
      JSON.parse(frameStorage.getItem(`${COMPOSER_DRAFT_KEY_PREFIX}t2`)!),
    ).toEqual({
      prompt: "Two",
      attachments: [],
    });
    expect(JSON.parse(frameStorage.getItem(NAME)!)).toEqual({
      ...value,
      state: { ...value.state, draftsByThreadKey: {} },
    });
  });

  it("reads them back whole, pictures and all; what outlasts the page has no pictures", () => {
    composerDraftStorage.setItem(NAME, JSON.stringify(value));
    expect(JSON.parse(composerDraftStorage.getItem(NAME)!)).toEqual(value);
    const kept = JSON.parse(keptComposerDrafts(NAME)!);
    expect(kept.state.draftsByThreadKey.t1).toEqual({
      prompt: "One",
      attachments: [],
    });
  });

  it("forgets a draft that is gone, with its pictures", () => {
    composerDraftStorage.setItem(NAME, JSON.stringify(value));
    const { t1: _gone, ...rest } = value.state.draftsByThreadKey;
    composerDraftStorage.setItem(
      NAME,
      JSON.stringify({
        ...value,
        state: { ...value.state, draftsByThreadKey: rest },
      }),
    );
    expect(frameStorage.getItem(`${COMPOSER_DRAFT_KEY_PREFIX}t1`)).toBeNull();
    expect(
      frameStorage.getItem("agents:composer-draft-pictures:v1:t1"),
    ).toBeNull();
    expect(
      Object.keys(
        JSON.parse(composerDraftStorage.getItem(NAME)!).state.draftsByThreadKey,
      ),
    ).toEqual(["t2"]);
    composerDraftStorage.removeItem(NAME);
    expect(frameStorage.length).toBe(0);
  });

  it("reads a value it did not take apart as it is", () => {
    const old = JSON.stringify({
      state: { draftsByThreadId: { t1: {} } },
      version: 2,
    });
    frameStorage.setItem(NAME, old);
    expect(composerDraftStorage.getItem(NAME)).toBe(old);
  });
});
