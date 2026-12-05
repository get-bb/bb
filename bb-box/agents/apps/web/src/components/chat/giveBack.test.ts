import { ThreadId } from "@bb-box/agents-shared/types";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  useComposerDraftStore,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
} from "~/composerDraftStore";
import { threadContextRecord } from "~/lib/composerContextRecords";
import { scopeThreadRef } from "~/model/environment";

import { giveBackToComposer, type GivenBack } from "./giveBack";

const thread = scopeThreadRef(ThreadId.make("thread-give-back"));
const draft = () => useComposerDraftStore.getState().getComposerDraft(thread);

const image = (id: string): ComposerImageAttachment => {
  const file = new File([new Uint8Array(4).fill(id.length)], `${id}.png`, {
    type: "image/png",
  });
  return {
    type: "image",
    id,
    name: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    previewUrl: `blob:${id}`,
    file,
  };
};
const file = (id: string): ComposerFileAttachment => {
  const body = new File([id], `${id}.pdf`, { type: "application/pdf" });
  return {
    type: "file",
    id,
    name: body.name,
    mimeType: body.type,
    sizeBytes: body.size,
    file: body,
  };
};
const linked = (name: string) =>
  threadContextRecord(scopeThreadRef(ThreadId.make(name)), name);

const message = (
  input: Partial<GivenBack> & { prompt: string },
): GivenBack => ({
  images: [],
  files: [],
  terminalContexts: [],
  reviewComments: [],
  threadContexts: [],
  ...input,
});

/** A person typing in the composer after the message was taken from it. */
const typeSince = (
  words: string,
  contexts: ReturnType<typeof linked>[] = [],
) => {
  const store = useComposerDraftStore.getState();
  store.setPrompt(thread, words);
  if (contexts.length > 0) store.setThreadContexts(thread, contexts);
};

beforeEach(() => {
  useComposerDraftStore.setState({
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    landingDraftThreadKey: null,
    stickyModel: null,
    stickyThinkingByModel: {},
  });
});

describe("giveBackToComposer", () => {
  it("brings a refused send that waited back before what was typed since, losing neither", () => {
    typeSince("typed since", [linked("newer")]);
    const words = giveBackToComposer(thread, [
      message({
        prompt: "the one that waited",
        images: [image("img-waited")],
        files: [file("file-waited")],
        threadContexts: [linked("waited")],
      }),
    ]);
    const now = draft()!;
    expect(now.prompt).toBe(words);
    expect(now.prompt.indexOf("the one that waited")).toBe(0);
    expect(now.prompt).toContain("typed since");
    expect(now.prompt.indexOf("typed since")).toBeGreaterThan(
      now.prompt.indexOf("the one that waited"),
    );
    expect(now.images.map((one) => one.id)).toEqual(["img-waited"]);
    expect(now.files.map((one) => one.id)).toEqual(["file-waited"]);
    expect(now.threadContexts.map((one) => one.label)).toEqual([
      "waited",
      "newer",
    ]);
  });

  it("brings a refused plan follow-up back before a newer draft, not over it", () => {
    typeSince("a newer draft", [linked("newer")]);
    giveBackToComposer(thread, [
      message({ prompt: "refine step two", threadContexts: [linked("plan")] }),
    ]);
    const now = draft()!;
    expect(now.prompt.startsWith("refine step two\n\n")).toBe(true);
    expect(now.prompt).toContain("a newer draft");
    expect(now.threadContexts.map((one) => one.label)).toEqual([
      "plan",
      "newer",
    ]);
  });

  it("puts a refused message into an empty composer as it was, and several in order", () => {
    giveBackToComposer(thread, [
      message({ prompt: "first" }),
      message({ prompt: "second" }),
    ]);
    expect(draft()?.prompt).toBe("first\n\nsecond");
  });

  it("leaves the composer alone when nothing comes back", () => {
    typeSince("untouched");
    expect(giveBackToComposer(thread, [])).toBe("untouched");
    expect(draft()?.prompt).toBe("untouched");
  });
});
