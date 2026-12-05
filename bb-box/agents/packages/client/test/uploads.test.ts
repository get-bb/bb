// A draft's uploads: a place asked for as at most a message's file may be, and only the
// person's own uploads let go of. The gateway's side is apps/server/test/page-uploads.test.ts.
import { MAX_MESSAGE_FILE_BYTES } from "@bb-box/agents-protocol";
import { describe, expect, it } from "vitest";
import { createUploads } from "../src/uploads.ts";

const UPLOAD = `u${"0123456789abcdef".repeat(2)}`;

function world(fail = false) {
  const calls: [string, Record<string, unknown>][] = [];
  const uploads = createUploads({
    call: async (op, input) => {
      calls.push([op, input]);
      if (fail) throw new Error("the gateway is not there");
      return {
        id: UPLOAD,
        url: `/api/v1/uploads/${UPLOAD}?s=x`,
        expiresAt: 5,
        more: true,
      };
    },
  });
  return { calls, uploads };
}

describe("createUploads", () => {
  it("asks for a place of the file's size, never more than a message's file may be", async () => {
    const { calls, uploads } = world();
    expect(await uploads.place(3)).toEqual({
      id: UPLOAD,
      url: `/api/v1/uploads/${UPLOAD}?s=x`,
      expiresAt: 5,
    });
    await uploads.place(MAX_MESSAGE_FILE_BYTES * 2);
    expect(calls).toEqual([
      ["uploads.place", { size: 3 }],
      ["uploads.place", { size: MAX_MESSAGE_FILE_BYTES }],
    ]);
  });

  it("says the type the upload is kept as, where there is one", async () => {
    const { calls, uploads } = world();
    await uploads.place(3, "image/png");
    await uploads.place(3, "");
    expect(calls).toEqual([
      ["uploads.place", { size: 3, contentType: "image/png" }],
      ["uploads.place", { size: 3 }],
    ]);
  });

  it("says when the upload is only to be saved by its link, which the server keeps briefly", async () => {
    const { calls, uploads } = world();
    await uploads.place(3, "text/markdown", "plan.md", { brief: true });
    await uploads.place(3, "text/markdown", "plan.md");
    expect(calls).toEqual([
      [
        "uploads.place",
        { size: 3, contentType: "text/markdown", name: "plan.md", brief: true },
      ],
      [
        "uploads.place",
        { size: 3, contentType: "text/markdown", name: "plan.md" },
      ],
    ]);
  });

  it("says the name the upload is saved under, where there is one", async () => {
    const { calls, uploads } = world();
    await uploads.place(3, "application/pdf", "Report Q4.pdf");
    await uploads.place(3, "application/pdf", " ");
    expect(calls).toEqual([
      [
        "uploads.place",
        { size: 3, contentType: "application/pdf", name: "Report Q4.pdf" },
      ],
      ["uploads.place", { size: 3, contentType: "application/pdf" }],
    ]);
  });

  it("lets go of an upload by its id, asks nothing for any other id, and says nothing of a failure", async () => {
    const { calls, uploads } = world(true);
    await uploads.remove(UPLOAD);
    await uploads.remove("img0-4-thr1msg1");
    expect(calls).toEqual([["uploads.delete", { id: UPLOAD }]]);
    await expect(uploads.place(3)).rejects.toThrow("the gateway is not there");
  });
});
