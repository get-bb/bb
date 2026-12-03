/**
 * Uploads and links on Do Code's open routes, through a real platform (bb box's slice 2): a
 * place to post a file's bytes to and a link to read a picture or a file by, both signed by Do
 * Code for one person and served at `/open/do-code/uploads/...` and `/open/do-code/pages/...`
 * with no session. Without a good signature every answer there is the same.
 */
import { imageAttachmentId, type ThreadState } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { cleanUp, type Person, type Running, withTwo } from "../../../platform/test/platform.ts";
import { Client, doCodeApps, echoEnv, requestId, settled } from "./helpers.ts";

let platform: Running;
let ws: string;
let people: { ada: Person; bea: Person };
let ada: Client;
let bea: Client;

beforeAll(async () => {
  ({ platform, workspace: ws, ...people } = await withTwo({ apps: doCodeApps(), env: echoEnv }));
  await platform.waitFor(/\[do-code\] ready/);
  ada = new Client(platform, people.ada, ws);
  bea = new Client(platform, people.bea, ws);
});
afterAll(async () => {
  if (process.env.SHOW) console.log(platform.output());
  await cleanUp();
});

/** A picture of one pixel. */
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
  "base64",
);
const open = `/open/do-code/`;
/** What a link answers, asked with no session: only the link itself is sent. */
const ask = (url: string, init?: RequestInit) =>
  fetch(new URL(url, platform.url), { redirect: "manual", ...init });

describe("uploads and links on open routes", () => {
  test("a file is posted to its place with no session, read back, and served by its link in a sandbox", async () => {
    const bytes = new TextEncoder().encode("notes for the agent\n".repeat(50));
    // The page's frame has an opaque origin, so it posts as `fetch(..., { mode: "no-cors" })`
    // does: with no type, and without reading the answer. The place says the type.
    const place = (await ada.ok("uploads.place", {
      size: bytes.length,
      contentType: "text/plain",
    })) as { id: string; url: string };
    expect(new URL(place.url).pathname.startsWith(`${open}uploads/`)).toBe(true);
    const retyped = new URL(place.url);
    retyped.searchParams.set("t", "text/html");
    expect((await ask(retyped.href, { method: "POST", body: bytes })).status).toBe(404);
    const posted = await ask(place.url, { method: "POST", body: bytes });
    expect(posted.status).toBe(204);

    expect(await ada.ok("uploads.about", { id: place.id })).toMatchObject({
      upload: { size: bytes.length, contentType: "text/plain" },
    });
    // Another member has no upload by that id: it is Ada's own.
    expect(await bea.ok("uploads.about", { id: place.id })).toEqual({ upload: null });

    const link = (await ada.ok("pages.link", { kind: "upload", id: place.id })) as { url: string };
    expect(new URL(link.url).pathname.startsWith(`${open}pages/`)).toBe(true);
    const served = await ask(link.url);
    expect(served.status).toBe(200);
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(bytes);
    // Not shown in a page of the platform's: a download, with no origin of its own.
    expect(served.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect(served.headers.get("content-security-policy")).toContain("sandbox");

    await ada.ok("uploads.delete", { id: place.id });
    expect(await ada.ok("uploads.about", { id: place.id })).toEqual({ upload: null });
    expect((await ask(link.url)).status).toBe(404);
  });

  test("a picture sent in a shared thread is read by its link by both members", async () => {
    const thread = (await ada.ok("threads.create", {
      text: "first words",
      requestId: requestId(),
    })) as { id: string };
    const messageId = `m-${requestId()}`;
    await ada.ok("threads.send", {
      threadId: thread.id,
      text: "look at this",
      images: [{ mimeType: "image/png", data: PIXEL.toString("base64") }],
      messageId,
      requestId: requestId(),
    });
    const view = await bea.follow(thread.id);
    await view.until(
      (state: ThreadState) =>
        settled(state) &&
        state.messages.some((one) => one.parts.some((part) => part.type === "image")),
    );
    const id = imageAttachmentId(thread.id, messageId, 0)!;
    for (const reader of [ada, bea]) {
      const link = (await reader.ok("pages.link", { kind: "image", threadId: thread.id, id })) as {
        url: string;
      };
      const served = await ask(link.url);
      expect(served.status).toBe(200);
      expect(served.headers.get("content-type")).toBe("image/png");
      expect(served.headers.get("content-security-policy")).toContain("sandbox");
      expect(Buffer.from(await served.arrayBuffer())).toEqual(PIXEL);
    }
  });

  test("a file larger than the open routes take is refused when its place is asked for, in words", async () => {
    const { status, body } = await ada.call("uploads.place", { size: 1024 * 1024 + 1 });
    expect(status).toBe(422);
    expect(JSON.stringify(body)).toContain(
      "That file is larger than 1 MB, the most this server takes for now.",
    );
    // Up to the limit, a place is given.
    expect(await ada.ok("uploads.place", { size: 1024 * 1024 })).toHaveProperty("url");
    const typed = await ada.call("uploads.place", { size: 10, contentType: "text/html\r\nx: y" });
    expect(typed.status).toBe(422);
  });

  test("without a good signature every answer is the same, whatever is asked", async () => {
    const place = (await ada.ok("uploads.place", { size: 10 })) as { id: string; url: string };
    const forged = new URL(place.url);
    forged.searchParams.set("u", "someone-else");
    const unsigned = new URL(place.url);
    unsigned.search = "";
    const answers = [
      await ask(forged.href, { method: "POST", body: "0123456789" }),
      await ask(unsigned.href, { method: "POST", body: "0123456789" }),
      // A good place, asked with the wrong method.
      await ask(place.url),
      await ask(`${open}pages/`),
      await ask(`${open}pages/image/t1/x?u=a&e=9999999999999&s=AAAA`),
      await ask(`${open}uploads/`),
      await ask(`${open}pages/../uploads/${place.id}`),
    ];
    const seen = await Promise.all(answers.map(async (one) => `${one.status} ${await one.text()}`));
    expect(new Set(seen)).toEqual(new Set(["404 There is nothing here."]));
    // Nothing was taken at the place by any of them.
    expect(await ada.ok("uploads.about", { id: place.id })).toEqual({ upload: null });
  });
});
