/**
 * Uploads and links on Do Code's open routes, through a real platform (bb box's slice 2): a
 * place to post a file's bytes to and a link to read a picture or a file by, both signed by Do
 * Code for one person and served at `/open/do-code/uploads/...` and `/open/do-code/pages/...`
 * with no session. Without a good signature every answer there is the same. Both routes are read
 * across origins (`crossOrigin` in app.json), as the page's frame, whose origin is opaque, reads
 * them: it posts a file as Do Code's own page does, with its type and its progress.
 */
import { imageAttachmentId, type ThreadState } from "@do-code/protocol";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  cleanUp,
  type Person,
  type Running,
  waitUntil,
  withTwo,
} from "../../../platform/test/platform.ts";
import { Client, doCodeApps, echoEnv, requestId, settled } from "./helpers.ts";

let platform: Running;
let ws: string;
let people: { ada: Person; bea: Person };
let ada: Client;
let bea: Client;

beforeAll(async () => {
  ({
    platform,
    workspace: ws,
    ...people
  } = await withTwo({ apps: doCodeApps(), env: echoEnv }));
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
/** The origin a sandboxed frame sends. */
const FRAME_ORIGIN = "null";
/** What a link answers, asked with no session: only the link itself is sent. */
const ask = (url: string, init?: RequestInit) =>
  fetch(new URL(url, platform.url), { redirect: "manual", ...init });

describe("uploads and links on open routes", () => {
  test("a file is posted to its place with no session, read back, and served by its link in a sandbox", async () => {
    const bytes = new TextEncoder().encode("notes for the agent\n".repeat(50));
    const place = (await ada.ok("uploads.place", {
      size: bytes.length,
      contentType: "text/plain",
    })) as { id: string; url: string };
    expect(new URL(place.url).pathname.startsWith(`${open}uploads/`)).toBe(
      true,
    );
    const retyped = new URL(place.url);
    retyped.searchParams.set("t", "text/html");
    expect(
      (await ask(retyped.href, { method: "POST", body: bytes })).status,
    ).toBe(404);
    // As the page posts it: asked first, since it sends its type, then sent and its answer read.
    const asked = await ask(place.url, {
      method: "OPTIONS",
      headers: {
        origin: FRAME_ORIGIN,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    expect(asked.status).toBe(204);
    expect(asked.headers.get("access-control-allow-origin")).toBe("*");
    expect(asked.headers.get("access-control-allow-methods")).toMatch(/POST/);
    expect(
      asked.headers.get("access-control-allow-headers")?.toLowerCase(),
    ).toContain("content-type");
    const posted = await ask(place.url, {
      method: "POST",
      headers: { origin: FRAME_ORIGIN, "content-type": "text/plain" },
      body: bytes,
    });
    expect(posted.status).toBe(204);
    expect(posted.headers.get("access-control-allow-origin")).toBe("*");

    expect(await ada.ok("uploads.about", { id: place.id })).toMatchObject({
      upload: { size: bytes.length, contentType: "text/plain" },
    });
    // Another member has no upload by that id: it is Ada's own.
    expect(await bea.ok("uploads.about", { id: place.id })).toEqual({
      upload: null,
    });

    const link = (await ada.ok("pages.link", {
      kind: "upload",
      id: place.id,
    })) as { url: string };
    expect(new URL(link.url).pathname.startsWith(`${open}pages/`)).toBe(true);
    const served = await ask(link.url, { headers: { origin: FRAME_ORIGIN } });
    expect(served.status).toBe(200);
    // Read by the frame too: its answer is readable from any origin, with no credentials.
    expect(served.headers.get("access-control-allow-origin")).toBe("*");
    expect(served.headers.get("access-control-allow-credentials")).toBeNull();
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(bytes);
    // Not shown in a page of the platform's: a download, with no origin of its own.
    expect(served.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect(served.headers.get("content-security-policy")).toContain("sandbox");

    // A place takes one upload: posting to it again is refused, and nothing is replaced.
    const again = await ask(place.url, {
      method: "POST",
      body: new TextEncoder().encode("other"),
    });
    expect([again.status, await again.text()]).toEqual([
      409,
      "Something was uploaded to this place already.",
    ]);
    expect(new Uint8Array(await (await ask(link.url)).arrayBuffer())).toEqual(
      bytes,
    );

    await ada.ok("uploads.delete", { id: place.id });
    expect(await ada.ok("uploads.about", { id: place.id })).toEqual({
      upload: null,
    });
    expect((await ask(link.url)).status).toBe(404);
    // Nor after it was deleted, while the place lasts.
    expect((await ask(place.url, { method: "POST", body: bytes })).status).toBe(
      409,
    );
    expect(await ada.ok("uploads.about", { id: place.id })).toEqual({
      upload: null,
    });
  });

  test("a place asked for with no type keeps plain bytes, whatever the post says it is", async () => {
    const page = new TextEncoder().encode(
      "<!doctype html><script>alert(1)</script>",
    );
    const place = (await ada.ok("uploads.place", { size: page.length })) as {
      id: string;
      url: string;
    };
    expect(new URL(place.url).searchParams.get("t")).toBe(
      "application/octet-stream",
    );
    const posted = await ask(place.url, {
      method: "POST",
      headers: { "content-type": "text/html" },
      body: page,
    });
    expect(posted.status).toBe(204);
    expect(await ada.ok("uploads.about", { id: place.id })).toMatchObject({
      upload: { contentType: "application/octet-stream" },
    });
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
        state.messages.some((one) =>
          one.parts.some((part) => part.type === "image"),
        ),
    );
    const id = imageAttachmentId(thread.id, messageId, 0)!;
    for (const reader of [ada, bea]) {
      const link = (await reader.ok("pages.link", {
        kind: "image",
        threadId: thread.id,
        id,
      })) as {
        url: string;
      };
      const served = await ask(link.url);
      expect(served.status).toBe(200);
      expect(served.headers.get("content-type")).toBe("image/png");
      expect(served.headers.get("content-security-policy")).toContain(
        "sandbox",
      );
      expect(Buffer.from(await served.arrayBuffer())).toEqual(PIXEL);
    }
  });

  test("a message's picture and an upload are given as a file to save by a link that says so, with the same checks", async () => {
    const place = (await ada.ok("uploads.place", {
      size: PIXEL.length,
      contentType: "image/png",
    })) as { id: string; url: string };
    expect((await ask(place.url, { method: "POST", body: PIXEL })).status).toBe(
      204,
    );
    const linkTo = async (client: Client, input: object) =>
      ((await client.ok("pages.link", input)) as { url: string }).url;
    const shown = await linkTo(ada, { kind: "upload", id: place.id });
    const saved = await linkTo(ada, {
      kind: "upload",
      id: place.id,
      download: true,
    });
    expect((await ask(shown)).headers.get("content-disposition")).toMatch(
      /^inline/,
    );
    const file = await ask(saved);
    expect(file.status).toBe(200);
    expect(file.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(Buffer.from(await file.arrayBuffer())).toEqual(PIXEL);
    // It is signed into the link: added to a link to show, or taken from one to save, the link
    // answers nothing.
    const added = new URL(shown, platform.url);
    added.searchParams.set("d", "1");
    const taken = new URL(saved, platform.url);
    taken.searchParams.delete("d");
    expect((await ask(added.href)).status).toBe(404);
    expect((await ask(taken.href)).status).toBe(404);
    // An upload is its uploader's alone, saved or shown: nobody else is given a link to it.
    const theirs = await bea.call("pages.link", {
      kind: "upload",
      id: place.id,
      download: true,
    });
    expect(theirs.status).toBe(422);
    expect(JSON.stringify(theirs.body)).toContain("NotFound");

    const thread = (await ada.ok("threads.create", {
      requestId: requestId(),
    })) as { id: string };
    const messageId = `m-${requestId()}`;
    await ada.ok("threads.send", {
      threadId: thread.id,
      text: "keep this",
      images: [{ mimeType: "image/png", data: PIXEL.toString("base64") }],
      messageId,
      requestId: requestId(),
    });
    const id = imageAttachmentId(thread.id, messageId, 0)!;
    const picture = await ask(
      await linkTo(bea, {
        kind: "image",
        threadId: thread.id,
        id,
        download: true,
      }),
    );
    expect(picture.status).toBe(200);
    expect(picture.headers.get("content-disposition")).toMatch(/^attachment/);
    expect(Buffer.from(await picture.arrayBuffer())).toEqual(PIXEL);
    // Nothing else is given that way.
    const other = await ada.call("pages.link", {
      kind: "file",
      threadId: thread.id,
      id: place.id,
      download: true,
    });
    expect(other.status).toBe(422);
    await ada.ok("uploads.delete", { id: place.id });
    expect((await ask(saved)).status).toBe(404);
  });

  test("a file is saved under the name it was uploaded with, cleaned, from its place and from the message that sent it, and a picture under one made up", async () => {
    const bytes = new TextEncoder().encode("the plan\n");
    // A space, a letter beyond ASCII, and folders someone tried to save it into.
    const name = "../Résumé notes/plan.txt";
    const place = (await ada.ok("uploads.place", {
      size: bytes.length,
      contentType: "text/plain",
      name,
    })) as { id: string; url: string };
    expect(new URL(place.url).pathname).not.toMatch(/%2F|Résumé|R%C3%A9sum/i);
    expect((await ask(place.url, { method: "POST", body: bytes })).status).toBe(
      204,
    );
    const kept = "Résumé notes_plan.txt";
    expect(await ada.ok("uploads.about", { id: place.id })).toMatchObject({
      upload: { name: kept },
    });
    // Saved with its own name, and an ASCII one for whatever cannot read that.
    const disposition = `attachment; filename="R_sum_ notes_plan.txt"; filename*=UTF-8''R%C3%A9sum%C3%A9%20notes_plan.txt`;
    const linkTo = async (client: Client, input: object) => {
      const { url } = (await client.ok("pages.link", input)) as { url: string };
      // Nothing of the name is in the link's path: the open route is never asked to pass it.
      expect(new URL(url, platform.url).pathname).not.toMatch(
        /%2F|plan|R%C3%A9sum/i,
      );
      return url;
    };
    const upload = await ask(
      await linkTo(ada, { kind: "upload", id: place.id, download: true }),
    );
    expect([upload.status, upload.headers.get("content-disposition")]).toEqual([
      200,
      disposition,
    ]);
    expect(new Uint8Array(await upload.arrayBuffer())).toEqual(bytes);

    // Sent in a message, under the name the page has for it, with a picture that has none, and a
    // file whose name is longer on disk, escaped, than any file's there may be.
    const long = `${"é".repeat(60)}.txt`;
    const second = (await ada.ok("uploads.place", {
      size: bytes.length,
      contentType: "text/plain",
      name: long,
    })) as { id: string; url: string };
    expect(
      (await ask(second.url, { method: "POST", body: bytes })).status,
    ).toBe(204);
    const thread = (await ada.ok("threads.create", {
      requestId: requestId(),
    })) as { id: string };
    const messageId = `m-${requestId()}`;
    await ada.ok("threads.send", {
      threadId: thread.id,
      text: "the plan, and a picture",
      images: [{ mimeType: "image/png", data: PIXEL.toString("base64") }],
      files: [
        { id: place.id, name, mimeType: "text/plain", size: bytes.length },
        {
          id: second.id,
          name: long,
          mimeType: "text/plain",
          size: bytes.length,
        },
      ],
      messageId,
      requestId: requestId(),
    });
    await (
      await bea.follow(thread.id)
    ).until(
      (state: ThreadState) =>
        settled(state) &&
        state.messages.some((one) =>
          one.parts.some((part) => part.type === "image"),
        ),
    );
    const file = await ask(
      await linkTo(bea, { kind: "file", threadId: thread.id, id: place.id }),
    );
    expect([file.status, file.headers.get("content-disposition")]).toEqual([
      200,
      disposition,
    ]);
    const longFile = await ask(
      await linkTo(bea, { kind: "file", threadId: thread.id, id: second.id }),
    );
    expect([
      longFile.status,
      longFile.headers.get("content-disposition"),
    ]).toEqual([
      200,
      `attachment; filename="${"_".repeat(60)}.txt"; filename*=UTF-8''${"%C3%A9".repeat(60)}.txt`,
    ]);
    const id = imageAttachmentId(thread.id, messageId, 0)!;
    const picture = await ask(
      await linkTo(bea, {
        kind: "image",
        threadId: thread.id,
        id,
        download: true,
      }),
    );
    expect([
      picture.status,
      picture.headers.get("content-disposition"),
    ]).toEqual([
      200,
      `attachment; filename="picture.png"; filename*=UTF-8''picture.png`,
    ]);
  });

  test("a person sends at most four at once, and keeps at most 200 unsent, refused in words", async () => {
    const one = new Uint8Array([7]);
    const place = async () =>
      (await bea.ok("uploads.place", { size: 1 })) as {
        id: string;
        url: string;
      };
    /** Bea's uploads no message took, as they are posted here. */
    let unsent = 0;

    // Four bodies that have begun, and wait.
    const release: (() => void)[] = [];
    const waiting = () => {
      let sent = false;
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (sent) {
            await new Promise<void>((resolve) => release.push(resolve));
            return controller.close();
          }
          sent = true;
          controller.enqueue(one);
        },
      });
    };
    const posts = (await Promise.all([0, 1, 2, 3].map(() => place()))).map(
      ({ url }) =>
        ask(url, {
          method: "POST",
          body: waiting(),
          duplex: "half",
        } as RequestInit),
    );
    // A fifth, once the four are under way, is refused in words.
    let refused: Response | undefined;
    await waitUntil(async () => {
      const answer = await ask((await place()).url, {
        method: "POST",
        body: one,
      });
      if (answer.status === 204) unsent += 1;
      if (answer.status === 429) refused = answer;
      return refused !== undefined;
    }, 60_000);
    expect(await refused!.text()).toBe(
      "You are sending 4 files already. Send this one once one of them is done.",
    );
    // Another person is not held to Bea's four.
    const adas = (await ada.ok("uploads.place", { size: 1 })) as {
      id: string;
      url: string;
    };
    expect((await ask(adas.url, { method: "POST", body: one })).status).toBe(
      204,
    );
    await ada.ok("uploads.delete", { id: adas.id });
    for (const done of release) done();
    expect((await Promise.all(posts)).map((answer) => answer.status)).toEqual([
      204, 204, 204, 204,
    ]);
    unsent += 4;

    // What waits for a message is counted: 200 files at most. Sent four at a time.
    while (unsent < 199) {
      const batch = await Promise.all(
        Array.from({ length: Math.min(4, 199 - unsent) }, async () => {
          const { url } = await place();
          return (await ask(url, { method: "POST", body: one })).status;
        }),
      );
      expect(batch.filter((status) => status !== 204)).toEqual([]);
      unsent += batch.length;
    }
    const [last, over] = [await place(), await place()];
    expect((await ask(last.url, { method: "POST", body: one })).status).toBe(
      204,
    );
    const full =
      "You have 200 files waiting to be sent already. Send them, or take some off, first.";
    // Refused where it is posted, and where a place is asked for.
    const posted = await ask(over.url, { method: "POST", body: one });
    expect([posted.status, await posted.text()]).toEqual([409, full]);
    const asked = await bea.call("uploads.place", { size: 1 });
    expect([asked.status, asked.body.error?.message]).toEqual([422, full]);
    // One taken off, there is room again.
    await bea.ok("uploads.delete", { id: last.id });
    expect((await ask(over.url, { method: "POST", body: one })).status).toBe(
      204,
    );
  });

  test("a file of up to a message's 25 MB goes through, and one larger is refused in words", async () => {
    const big = new Uint8Array(24 * 1024 * 1024);
    for (let at = 0; at < big.length; at += 4096) big[at] = at % 251;
    const place = (await ada.ok("uploads.place", {
      size: big.length,
      contentType: "application/octet-stream",
    })) as { id: string; url: string };
    const posted = await ask(place.url, {
      method: "POST",
      headers: {
        origin: FRAME_ORIGIN,
        "content-type": "application/octet-stream",
      },
      body: big,
    });
    expect(posted.status).toBe(204);
    const link = (await ada.ok("pages.link", {
      kind: "upload",
      id: place.id,
    })) as { url: string };
    const served = await ask(link.url);
    expect(served.status).toBe(200);
    expect(
      Buffer.from(await served.arrayBuffer()).equals(Buffer.from(big)),
    ).toBe(true);
    await ada.ok("uploads.delete", { id: place.id });

    const { status, body } = await ada.call("uploads.place", {
      size: 25 * 1024 * 1024 + 1,
    });
    expect(status).toBe(422);
    expect(JSON.stringify(body)).toContain(
      "That file is larger than 25 MB, the most a message's file may be.",
    );
    expect(
      await ada.ok("uploads.place", { size: 25 * 1024 * 1024 }),
    ).toHaveProperty("url");
    const typed = await ada.call("uploads.place", {
      size: 10,
      contentType: "text/html\r\nx: y",
    });
    expect(typed.status).toBe(422);
  });

  test("without a good signature every answer is the same, whatever is asked", async () => {
    const place = (await ada.ok("uploads.place", { size: 10 })) as {
      id: string;
      url: string;
    };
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
    const seen = await Promise.all(
      answers.map(async (one) => `${one.status} ${await one.text()}`),
    );
    expect(new Set(seen)).toEqual(new Set(["404 There is nothing here."]));
    // Nothing was taken at the place by any of them.
    expect(await ada.ok("uploads.about", { id: place.id })).toEqual({
      upload: null,
    });
  });
});
