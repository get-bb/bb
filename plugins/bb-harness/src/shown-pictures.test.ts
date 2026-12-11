import type { ConversationId } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";
import { PICTURES_PER_MESSAGE } from "./attachments.js";
import {
  PICTURE_NAMES_DETAIL,
  SHOWN_PICTURES_DETAIL,
  pictureFileName,
  shownPicturesOf,
  withShownPictures,
  type PictureWrite,
} from "./shown-pictures.js";

const CONVERSATION = 7 as ConversationId;

function picture(seed: number, mimeType = "image/png") {
  return {
    type: "image" as const,
    data: Buffer.from([seed, seed + 1, seed + 2]).toString("base64"),
    mimeType,
  };
}

function keeper(fail: (write: PictureWrite) => boolean = () => false) {
  const written: PictureWrite[] = [];
  const logged: string[] = [];
  return {
    written,
    logged,
    args: {
      write: async (conversationId: ConversationId, write: PictureWrite) => {
        expect(conversationId).toBe(CONVERSATION);
        if (fail(write)) {
          throw new Error("the disk is full");
        }
        written.push(write);
        return { path: `agent/${written.length}/${write.name}` };
      },
      log: (message: string) => {
        logged.push(message);
      },
    },
  };
}

describe("pictures shown to the person", () => {
  it("keeps each picture a script's result shows, names those it read after their files, and lists where", async () => {
    const kept = keeper();
    const result = await withShownPictures(
      kept.args,
      CONVERSATION,
      { id: "call_1", name: "codemode" },
      {
        output: [
          { type: "text", text: "Script completed" },
          picture(1),
          { type: "text", text: "Read image file /tmp/a.png on bee" },
          picture(2, "image/jpeg"),
        ],
        details: { calls: [], [PICTURE_NAMES_DETAIL]: ["/tmp/shots/a.png"] },
      },
    );
    expect(kept.written.map((write) => [write.name, write.mimeType])).toEqual([
      ["picture-1.png", "image/png"],
      ["a.jpg", "image/jpeg"],
    ]);
    expect([...(kept.written[1]?.bytes ?? [])]).toEqual([2, 3, 4]);
    expect(result?.details).toEqual({
      calls: [],
      [PICTURE_NAMES_DETAIL]: ["/tmp/shots/a.png"],
      [SHOWN_PICTURES_DETAIL]: [
        { path: "agent/1/picture-1.png", mimeType: "image/png" },
        { path: "agent/2/a.jpg", mimeType: "image/jpeg" },
      ],
    });
    expect(result?.output).toHaveLength(4);
    expect(shownPicturesOf(result?.details)).toEqual([
      { path: "agent/1/picture-1.png", mimeType: "image/png" },
      { path: "agent/2/a.jpg", mimeType: "image/jpeg" },
    ]);
  });

  it(`shows the person at most ${PICTURES_PER_MESSAGE} pictures of one result, the first ones`, async () => {
    const kept = keeper();
    const result = await withShownPictures(
      kept.args,
      CONVERSATION,
      { id: "call_1", name: "codemode" },
      {
        output: Array.from({ length: PICTURES_PER_MESSAGE + 2 }, (_, index) =>
          picture(index * 3),
        ),
        details: {},
      },
    );
    expect(kept.written).toHaveLength(PICTURES_PER_MESSAGE);
    expect(shownPicturesOf(result?.details)).toHaveLength(PICTURES_PER_MESSAGE);
    expect([...(kept.written[0]?.bytes ?? [])]).toEqual([0, 1, 2]);
  });

  it("leaves out a picture it cannot keep, and a result with nothing kept as it is", async () => {
    const kept = keeper((write) => write.name === "picture-1.png");
    const result = await withShownPictures(
      kept.args,
      CONVERSATION,
      { id: "call_1", name: "codemode" },
      { output: [picture(1), picture(4)], details: { calls: [] } },
    );
    expect(shownPicturesOf(result?.details)).toEqual([
      { path: "agent/1/picture-2.png", mimeType: "image/png" },
    ]);
    expect(kept.logged).toEqual([
      "a picture of codemode call call_1 is not shown to the person",
    ]);

    const none = keeper(() => true);
    expect(
      await withShownPictures(
        none.args,
        CONVERSATION,
        { id: "call_2", name: "read" },
        { output: [picture(1)], details: { path: "/tmp/a.png" } },
      ),
    ).toBeUndefined();
  });

  it("adds nothing for a script's own call, a result without pictures, or details it cannot add to", async () => {
    const kept = keeper();
    const cases = [
      {
        call: { id: "call_1/c1", name: "read", parent: { callId: "call_1" } },
        result: { output: [picture(1)], details: {} },
      },
      {
        call: { id: "call_2", name: "bash" },
        result: { output: [{ type: "text" as const, text: "ok" }] },
      },
      {
        call: { id: "call_3", name: "mcp" },
        result: { output: [picture(1)], details: ["a list"] },
      },
    ];
    for (const { call, result } of cases) {
      expect(
        await withShownPictures(kept.args, CONVERSATION, call, result),
      ).toBeUndefined();
    }
    expect(kept.written).toEqual([]);
  });

  it("names a kept picture after the file it was read from, with the extension of the type it is shown as", () => {
    expect(pictureFileName("/home/me/shot.txt", 0, "image/png")).toBe(
      "shot.png",
    );
    expect(pictureFileName("C:\\shots\\big.png", 0, "image/jpeg")).toBe(
      "big.jpg",
    );
    expect(pictureFileName("", 2, "image/webp")).toBe("picture-3.webp");
    expect(pictureFileName(undefined, 0, "image/gif")).toBe("picture-1.gif");
  });

  it("reads only well-formed entries of a result's shown pictures", () => {
    expect(shownPicturesOf(undefined)).toEqual([]);
    expect(
      shownPicturesOf({
        [SHOWN_PICTURES_DETAIL]: [
          { path: "agent/1/a.png", mimeType: "image/png" },
          { path: "", mimeType: "image/png" },
          { mimeType: "image/png" },
          "agent/2/b.png",
        ],
      }),
    ).toEqual([{ path: "agent/1/a.png", mimeType: "image/png" }]);
  });
});
