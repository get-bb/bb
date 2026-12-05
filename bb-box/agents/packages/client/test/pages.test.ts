// A link to save, not to show: `pages.link`'s `download`, asked for a message's picture and an
// upload not yet sent, the two kinds the gateway answers as a file to save.
import { fileAttachmentId, imageAttachmentId } from "@bb-box/agents-protocol";
import { describe, expect, it } from "vitest";

import { createPages, savesByLink } from "../src/pages.ts";

const THREAD = "3f6c1a52-27a8-4d0e-9a4b-0f1c2d3e4f50";
const UPLOAD = `u${"ab".repeat(16)}`;
const picture = imageAttachmentId(THREAD, "m1", 0)!;
const file = fileAttachmentId(THREAD, UPLOAD)!;

/** The links asked for, and what each was asked with. */
const asked = () => {
  const calls: { op: string; input: Record<string, unknown> }[] = [];
  const pages = createPages({
    call: async (op, input) => {
      calls.push({ op, input });
      if (op === "uploads.about") return { upload: { id: UPLOAD } };
      return { url: "/open/agents/pages/x", expiresAt: 1 };
    },
  });
  return { calls, pages };
};

describe("a link to save", () => {
  it("is asked for with `download` for a picture of a message and an upload not yet sent", async () => {
    const { calls, pages } = asked();
    await pages.link({
      _tag: "attachment",
      attachmentId: picture,
      disposition: "attachment",
    });
    await pages.link({
      _tag: "attachment",
      attachmentId: UPLOAD,
      disposition: "attachment",
    });
    expect(
      calls.filter((one) => one.op === "pages.link").map((one) => one.input),
    ).toEqual([
      { kind: "image", threadId: THREAD, id: picture, download: true },
      { kind: "upload", id: UPLOAD, download: true },
    ]);
  });

  it("is not asked for to show them, nor for a file a thread keeps, which the gateway refuses it", async () => {
    const { calls, pages } = asked();
    await pages.link({
      _tag: "attachment",
      attachmentId: picture,
      disposition: "inline",
    });
    await pages.link({ _tag: "attachment", attachmentId: UPLOAD });
    await pages.link({
      _tag: "attachment",
      attachmentId: file,
      disposition: "attachment",
    });
    expect(
      calls
        .filter((one) => one.op === "pages.link")
        .map((one) => "download" in one.input),
    ).toEqual([false, false, false]);
    expect([picture, UPLOAD, file].map(savesByLink)).toEqual([
      true,
      true,
      false,
    ]);
  });
});
