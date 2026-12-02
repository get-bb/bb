import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FetchedProjectAttachment } from "../project-attachments.js";
import { stagePromptAttachments } from "./prompt-attachments.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

async function* chunks(text: string): AsyncGenerator<Uint8Array> {
  if (text.length > 0) yield Buffer.from(text);
}

describe("stagePromptAttachments", () => {
  it.each<{ name: string; download: () => FetchedProjectAttachment }>([
    {
      name: "a download that ends before its reported length",
      download: () => ({ content: chunks("abc"), sizeBytes: 12 }),
    },
    {
      name: "an empty download with a reported length of zero",
      download: () => ({ content: chunks(""), sizeBytes: 0 }),
    },
    {
      name: "an empty download without a reported length",
      download: () => ({ content: chunks(""), sizeBytes: null }),
    },
  ])("rejects an image from $name", async ({ download }) => {
    const root = await mkdtemp(path.join(tmpdir(), "bb-stage-image-"));
    roots.push(root);

    await expect(
      stagePromptAttachments({
        fetchProjectAttachment: async () => download(),
        input: [{ type: "localImage", path: "capture.png" }],
        projectId: "project-1",
        requestId: "creq_23456789ab",
        threadId: "thread-1",
        threadStorageRootPath: root,
      }),
    ).rejects.toMatchObject({ code: "attachment_unavailable" });
    await expect(readdir(path.join(root, "thread-1"))).resolves.toEqual([]);
  });
});
