// agents: which changes of a draft are written to the backend at once (K24). A keystroke's
// change waits for the next (the store's 300 ms, then a draft key's 600 ms): a page left in that
// wait loses the last words typed, which is fair. A draft emptied by a send, and a file taken
// out of a draft, are written at once: left in that wait, the page would bring the sent words,
// or the file, back.
import {
  keepFrameStorage,
  type Keeper,
} from "@bb-box/agents-client/frameStorage";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { COMPOSER_DRAFT_KEY_PREFIX } from "./composerDraftKeeping";
import {
  DraftId,
  useComposerDraftStore,
  type ComposerFileAttachment,
} from "./composerDraftStore";
import { keptWriteDelay } from "./kept";

const draftId = DraftId.make("draft-kept-at-once");
const KEY = `${COMPOSER_DRAFT_KEY_PREFIX}${draftId}`;

const file: ComposerFileAttachment = {
  type: "file",
  id: "notes",
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 4,
  file: new File(["note"], "notes.txt", { type: "text/plain" }),
};

let written: { key: string; value: string | null }[] = [];
let stop: () => void = () => {};
const keeper: Keeper = {
  kept: async () => [],
  keep: async (key, value) => {
    written.push({ key, value });
    return written.length;
  },
  follow: async () => () => {},
};
/** What was written of the draft, as its words and files (null: the draft was forgotten). */
const draftWrites = () =>
  written
    .filter((write) => write.key === KEY)
    .map((write) => {
      if (write.value === null) return null;
      const draft = JSON.parse(write.value) as {
        prompt: string;
        files?: { name: string }[];
      };
      return {
        prompt: draft.prompt,
        files: (draft.files ?? []).map((one) => one.name),
      };
    });

beforeEach(async () => {
  vi.useFakeTimers();
  written = [];
  stop = await keepFrameStorage(keeper, { delayOf: keptWriteDelay });
});

afterEach(() => {
  useComposerDraftStore.getState().clearComposerContent(draftId);
  stop();
  vi.useRealTimers();
});

describe("A draft's changes, written to the backend", () => {
  it("waits for the next keystroke after words are typed", async () => {
    useComposerDraftStore
      .getState()
      .setPrompt(draftId, "Plan the pricing cache");
    await vi.advanceTimersByTimeAsync(899);
    expect(draftWrites()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(draftWrites()).toEqual([
      { prompt: "Plan the pricing cache", files: [] },
    ]);
  });

  it("writes a draft emptied by a send at once", async () => {
    useComposerDraftStore
      .getState()
      .setPrompt(draftId, "Plan the pricing cache");
    await vi.advanceTimersByTimeAsync(1_000);
    written = [];
    useComposerDraftStore.getState().clearComposerContent(draftId);
    expect(draftWrites()).toEqual([null]);
  });

  it("writes a file taken out of a draft at once", async () => {
    const store = useComposerDraftStore.getState();
    store.setPrompt(draftId, "Read this");
    store.addFiles(draftId, [file]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(draftWrites().at(-1)).toEqual({
      prompt: "Read this",
      files: ["notes.txt"],
    });
    written = [];
    store.removeFile(draftId, file.id);
    expect(draftWrites()).toEqual([{ prompt: "Read this", files: [] }]);
  });
});
