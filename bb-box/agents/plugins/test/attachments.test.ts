// A file sent with a message: taken from where its sender uploaded it into the thread's own
// keeping, told to the model by name, and put on a machine when the agent asks for it.
import {
  SAVE_ATTACHMENT_TOOL,
  type ThreadState,
} from "@bb-box/agents-protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attachmentFileName } from "../machines/server.ts";
import {
  type Bb,
  callTool,
  deployment,
  newThread,
  settled,
} from "./helpers.ts";

const ID = `u${"0123456789abcdef".repeat(2)}`;
const OTHER = `u${"f".repeat(32)}`;
/** Not text: every byte from 0 to 255, so a file that was carried as text would not survive. */
const BYTES = Uint8Array.from({ length: 256 }, (_, index) => index);

describe("a file attached to a message", () => {
  let bb: Bb;
  beforeAll(async () => {
    bb = await deployment({ AGENTS_SANDBOX: "stand-in" });
  });
  afterAll(() => bb.close());

  const stateOf = (threadId: string) =>
    bb.api<ThreadState>("sawyer", "GET", `/api/v1/threads/${threadId}/state`);
  const uploaded = (id: string, user = "sawyer") =>
    bb.platform.uploads.put(`${user}/${id}`, BYTES, {
      contentType: "video/mp4",
    });
  let serial = 0;
  const send = (threadId: string, body: object) =>
    bb.request("sawyer", "POST", `/api/v1/threads/${threadId}/messages`, {
      text: "have a look",
      requestId: `attached-${++serial}`,
      ...body,
    });
  const file = {
    id: ID,
    name: "bug repro.mp4",
    mimeType: "application/octet-stream",
    size: 1,
  };

  it("is taken into the thread, shown on the message and told to the model with its id", async () => {
    const thread = await newThread(bb);
    await uploaded(ID);
    // `/saw <words>`: the echo model says whether those words were in what it was sent.
    const text = `/saw "bug repro.mp4" (video/mp4, 1 KB, id ${ID}). The server keeps it; none is on a machine yet. To open one, call \`${SAVE_ATTACHMENT_TOOL}\` with its id`;
    expect(
      (await send(thread.id, { text, files: [file] })).status,
    ).toBeLessThan(300);
    const state = await bb.follow("sawyer", thread.id, settled);
    const message = state.messages.find((one) => one.role === "user")!;
    // What was uploaded says its kind and size, whatever the message claimed.
    expect(message.files).toEqual([
      { id: ID, name: "bug repro.mp4", mimeType: "video/mp4", size: 256 },
    ]);
    // The upload is the thread's now, and no longer waits under its sender.
    expect(await bb.platform.uploads.head(`sawyer/${ID}`)).toBeUndefined();
    // The note is there for the model to read.
    expect(JSON.stringify(state.messages.at(-1)!.parts)).toContain("Seen.");

    // The thread hands the bytes over as they were, with the name.
    const answer = await bb.platform.threads
      .get(thread.id)
      .fetch(new Request(`http://thread/attachments/${ID}`));
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("video/mp4");
    expect(decodeURIComponent(answer.headers.get("x-agents-file-name")!)).toBe(
      "bug repro.mp4",
    );
    expect(new Uint8Array(await answer.arrayBuffer())).toEqual(BYTES);
    // What it is, without its bytes; and only a piece of it, when that is asked for.
    const head = await bb.platform.threads
      .get(thread.id)
      .fetch(
        new Request(`http://thread/attachments/${ID}`, { method: "HEAD" }),
      );
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("256");
    expect(head.headers.get("content-type")).toBe("video/mp4");
    const piece = await bb.platform.threads.get(thread.id).fetch(
      new Request(`http://thread/attachments/${ID}`, {
        headers: { range: "bytes=10-19" },
      }),
    );
    expect(piece.status).toBe(206);
    expect(piece.headers.get("content-range")).toBe("bytes 10-19/256");
    expect(new Uint8Array(await piece.arrayBuffer())).toEqual(
      BYTES.slice(10, 20),
    );
    const none = await bb.platform.threads
      .get(thread.id)
      .fetch(new Request(`http://thread/attachments/${OTHER}`));
    expect(none.status).toBe(404);

    // The agent puts it on its machine and is told where; the bytes arrive unchanged.
    const saved = await callTool(bb, thread.id, SAVE_ATTACHMENT_TOOL, {
      id: ID,
    });
    expect(saved.call.status).toBe("done");
    const path = /at (\/.*)$/.exec(String(saved.call.output))?.[1];
    expect(path).toMatch(
      new RegExp(`/\\.bb-box/attachments/${ID}/bug repro\\.mp4$`),
    );
    const sum = await callTool(bb, thread.id, "bash", {
      command: `od -An -v -tu1 '${path}' | tr -s ' \\n' ' '`,
    });
    expect(String(sum.call.output).trim().split(" ").map(Number)).toEqual([
      ...BYTES,
    ]);

    // Somewhere it names, too; and an id that is no file of the thread is said to be none.
    const placed = await callTool(bb, thread.id, SAVE_ATTACHMENT_TOOL, {
      id: ID,
      path: "clips/repro.mp4",
    });
    expect(String(placed.call.output)).toMatch(/clips\/repro\.mp4$/);
    const missing = await callTool(bb, thread.id, SAVE_ATTACHMENT_TOOL, {
      id: OTHER,
    });
    expect(missing.call.status).toBe("error");
    expect(String(missing.call.output)).toContain("no attached file");
  });

  it("is refused when it was never uploaded, or was uploaded by someone else", async () => {
    const thread = await newThread(bb);
    const never = await send(thread.id, { files: [{ ...file, id: OTHER }] });
    expect(never.status).toBe(400);
    expect(JSON.stringify(await never.json())).toContain(
      "no longer on the server",
    );
    await bb.person("eve");
    await uploaded(OTHER, "eve");
    expect(
      (await send(thread.id, { files: [{ ...file, id: OTHER }] })).status,
    ).toBe(400);
    expect((await stateOf(thread.id)).messages).toHaveLength(0);
  });

  it("waits in the queue with its message", async () => {
    const thread = await newThread(bb);
    const id = `u${"a".repeat(32)}`;
    await uploaded(id);
    await send(thread.id, { text: "first" });
    await send(thread.id, {
      text: "second",
      delivery: "queue",
      files: [{ ...file, id }],
    });
    const state = await bb.follow(
      "sawyer",
      thread.id,
      (next) =>
        settled(next) &&
        next.messages.filter((one) => one.role === "user").length === 2,
    );
    expect(
      state.messages.filter((one) => one.role === "user")[1]!.files,
    ).toEqual([
      { id, name: "bug repro.mp4", mimeType: "video/mp4", size: 256 },
    ]);
  });
});

describe("an attached file's name on a machine", () => {
  it("has no separators, and is never empty or a way up", () => {
    expect(attachmentFileName("clip.mp4")).toBe("clip.mp4");
    expect(attachmentFileName("../../etc/passwd")).toBe(".._.._etc_passwd");
    expect(attachmentFileName("a\\b\u0000c")).toBe("a_b_c");
    expect(attachmentFileName("..")).toBe("file");
    expect(attachmentFileName("  ")).toBe("file");
  });
});
