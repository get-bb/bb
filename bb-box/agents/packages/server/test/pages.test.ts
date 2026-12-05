// Pages under a link: how a link is signed and read, how what it names is served, and the pieces
// the `pages` operations are made of. What a deployment reads for a link, and the operations
// themselves, are tested with the built-in plugins (plugins/test/pages-links.test.ts).
import { describe, expect, it } from "vitest";
import {
  bytesFile,
  FILE_PIECE_BYTES,
  type StoredFile,
  fileResponse,
  imageAttachmentId,
  imageOfAttachmentId,
  mediaPlaceOf,
  PAGE_LINK_TTL_MS,
  type PageLink,
  type PageReads,
  pageLinkFor,
  readPageLink,
  servePage,
  signPageLink,
  toBase64Url,
  UPLOAD_LINK_THREAD,
} from "../src/pages.ts";

const SECRET = "a secret of the deployment";
const NOW = 1_800_000_000_000;
const ORIGIN = "http://agents.test";
const POLICY = "sandbox allow-scripts; default-src 'none'";

const link: PageLink = {
  kind: "visual",
  threadId: "thr:1.a",
  id: "vis_abcdefghij",
  userId: "ada",
  expiresAt: NOW + 60_000,
};
const urlOf = (path: string) => new URL(path, ORIGIN);
/** How a link writes what it names in its path: base64url, which holds no `/`. */
const written = (id: string) => toBase64Url(new TextEncoder().encode(id));

describe("a signed link to a page", () => {
  it("reads back as what was signed, until it runs out", async () => {
    const path = await signPageLink(SECRET, link);
    expect(
      path.startsWith(
        `/api/v1/pages/visual/thr%3A1.a/${written("vis_abcdefghij")}?`,
      ),
    ).toBe(true);
    expect(await readPageLink(SECRET, urlOf(path), NOW)).toEqual(link);
    expect(await readPageLink(SECRET, urlOf(path), link.expiresAt - 1)).toEqual(
      link,
    );
    expect(
      await readPageLink(SECRET, urlOf(path), link.expiresAt),
    ).toBeUndefined();
  });

  it("is no link under any other path", async () => {
    const path = await signPageLink(SECRET, link);
    const before = path.replace("/api/v1/pages/", "/api/agents/pages/");
    expect(await readPageLink(SECRET, urlOf(before), NOW)).toBeUndefined();
    expect(
      await readPageLink(
        SECRET,
        urlOf(path.replace("/api/v1/pages/", "/api/v1/other/")),
        NOW,
      ),
    ).toBeUndefined();
  });

  it("is refused once any part of it was changed", async () => {
    const path = await signPageLink(SECRET, link);
    const changed = (change: (url: URL) => void) => {
      const url = urlOf(path);
      change(url);
      return readPageLink(SECRET, url, NOW);
    };
    // A later expiry, another person, another page, another thread, the other kind.
    expect(
      await changed((url) =>
        url.searchParams.set("e", String(link.expiresAt + 1)),
      ),
    ).toBeUndefined();
    expect(
      await changed((url) => url.searchParams.set("u", "eve")),
    ).toBeUndefined();
    expect(
      await changed(
        (url) =>
          (url.pathname = url.pathname.replace(
            written("vis_abcdefghij"),
            written("vis_zzzzzzzzzz"),
          )),
      ),
    ).toBeUndefined();
    expect(
      await changed(
        (url) =>
          (url.pathname = url.pathname.replace("thr%3A1.a", "thr%3A2.a")),
      ),
    ).toBeUndefined();
    expect(
      await changed(
        (url) => (url.pathname = url.pathname.replace("/visual/", "/panel/")),
      ),
    ).toBeUndefined();
    expect(
      await changed((url) => url.searchParams.set("s", "AAAA")),
    ).toBeUndefined();
    expect(
      await changed((url) => url.searchParams.delete("s")),
    ).toBeUndefined();
    expect(
      await changed((url) => url.searchParams.set("s", "not base64!")),
    ).toBeUndefined();
  });

  it("is refused under another secret, and none is made or read with no secret", async () => {
    const path = await signPageLink(SECRET, link);
    expect(
      await readPageLink("another secret", urlOf(path), NOW),
    ).toBeUndefined();
    expect(await readPageLink("", urlOf(path), NOW)).toBeUndefined();
    await expect(signPageLink("", link)).rejects.toThrow();
  });

  it("cannot be made for a field that would run into the next", async () => {
    await expect(
      signPageLink(SECRET, { ...link, id: "a\nb" }),
    ).rejects.toThrow();
    await expect(
      signPageLink(SECRET, { ...link, userId: "" }),
    ).rejects.toThrow();
  });
});

/** An upload's id, and what was uploaded: ten bytes. */
const UPLOAD = `u${"0123456789abcdef".repeat(2)}`;
const CLIP = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
const PICTURE = imageAttachmentId("thr1", "msg-1", 0)!;

/**
 * One thread, `thr1`, that ada reads and eve does not, with a visual, a panel, a picture, a file,
 * a picture on a machine, and an upload of ada's.
 */
function world() {
  const readers = new Set(["ada"]);
  const asked: PageLink[] = [];
  const theirs = (named: PageLink) => readers.has(named.userId);
  const reads: PageReads = {
    page: async (named) => {
      asked.push(named);
      if (!theirs(named)) return undefined;
      if (named.threadId !== "thr1") return undefined;
      if (named.kind === "visual" && named.id === "vis_abcdefghij") {
        return { html: "<h1>hello visual</h1>", contentSecurityPolicy: POLICY };
      }
      if (named.kind === "panel" && named.id === "p1") {
        return { html: "<ul><li>one</li></ul>", contentSecurityPolicy: POLICY };
      }
      return undefined;
    },
    image: async (named) => {
      asked.push(named);
      return theirs(named) && named.id === PICTURE
        ? bytesFile(CLIP, "image/png")
        : undefined;
    },
    file: async (named) => {
      asked.push(named);
      if (!theirs(named)) return undefined;
      // Let go of two minutes from now, as a brief upload is at its hour.
      if (named.kind === "upload" && named.id === UPLOAD) {
        return { ...bytesFile(CLIP, "video/mp4"), expiresAt: NOW + 120_000 };
      }
      if (
        named.kind === "file" &&
        named.threadId === "thr1" &&
        named.id === UPLOAD
      ) {
        return bytesFile(CLIP, "video/mp4", "clip one.mp4");
      }
      return undefined;
    },
    media: async (named) => {
      asked.push(named);
      if (named.threadId !== "thr1" || !theirs(named)) return undefined;
      return mediaPlaceOf(named.threadId, named.id)?.path === "/tmp/shot.png"
        ? bytesFile(CLIP, "image/png", "shot.png")
        : undefined;
    },
  };
  let now = NOW;
  const serve = (url: URL | string, init?: RequestInit) =>
    servePage(new Request(new URL(url, ORIGIN), init), {
      secret: SECRET,
      reads,
      decoratePage: (html) => `<!--the app's bootstrap-->${html}`,
      now: () => now,
    }).then((response) => {
      if (response === undefined) throw new Error("not a page's path");
      return response;
    });
  /** A link signed for ada, as the `pages` operations make them for the page. */
  const linkFor = async (
    kind: PageLink["kind"],
    threadId: string,
    id: string,
    userId = "ada",
  ) => (await pageLinkFor(SECRET, { kind, threadId, id, userId }, now)).url;
  return { readers, asked, serve, linkFor, later: (ms: number) => (now += ms) };
}

describe("a page under its link", () => {
  it("serves a visual as the app frames it, under the backend's policy, with no cookie", async () => {
    const { serve, linkFor, asked } = world();
    const response = await serve(
      await linkFor("visual", "thr1", "vis_abcdefghij"),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "text/html; charset=utf-8",
    );
    expect(response.headers.get("content-security-policy")).toBe(POLICY);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("cache-control")).toBe(
      `private, max-age=${PAGE_LINK_TTL_MS / 1000}`,
    );
    expect(await response.text()).toBe(
      "<!--the app's bootstrap--><h1>hello visual</h1>",
    );
    // It was read as the person who asked for the link.
    expect(asked).toEqual([
      {
        kind: "visual",
        threadId: "thr1",
        id: "vis_abcdefghij",
        userId: "ada",
        expiresAt: NOW + PAGE_LINK_TTL_MS,
      },
    ]);
  });

  it("serves a panel's page, which the browser never keeps", async () => {
    const { serve, linkFor } = world();
    const panel = await serve(await linkFor("panel", "thr1", "p1"));
    expect(panel.headers.get("cache-control")).toBe("no-store");
    expect(await panel.text()).toContain("<li>one</li>");
  });

  it("is refused when the link is not ours or has run out, and nothing is read for it", async () => {
    const { serve, linkFor, asked, later } = world();
    const url = new URL(
      await linkFor("visual", "thr1", "vis_abcdefghij"),
      ORIGIN,
    );
    const forged = new URL(url);
    forged.searchParams.set("u", "eve");
    const nothing = async (response: Response) => [
      response.status,
      await response.text(),
    ];
    const refused = [404, "There is nothing here."];
    expect(await nothing(await serve(forged))).toEqual(refused);
    expect(
      await nothing(await serve("/api/v1/pages/visual/thr1/vis_abcdefghij")),
    ).toEqual(refused);
    expect(await nothing(await serve(url, { method: "POST" }))).toEqual(
      refused,
    );
    later(PAGE_LINK_TTL_MS);
    expect(await nothing(await serve(url))).toEqual(refused);
    expect(asked).toEqual([]);
  });

  it("is gone for a person who may no longer read the thread, though the link is still good", async () => {
    const { serve, linkFor, readers } = world();
    const url = await linkFor("visual", "thr1", "vis_abcdefghij");
    readers.delete("ada");
    const response = await serve(url);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("text/plain");
  });

  it("is no page for any other path", async () => {
    const response = await servePage(
      new Request(`${ORIGIN}/api/v1/pages/panels/thr1`),
      {
        secret: SECRET,
        reads: world() as never,
      },
    );
    expect(response).toBeUndefined();
  });
});

describe("a picture, a file and an upload under a link", () => {
  it("serves a picture of a message, kept by the browser for as long as the link lasts", async () => {
    const { serve, linkFor } = world();
    const response = await serve(await linkFor("image", "thr1", PICTURE));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe(
      `private, max-age=${PAGE_LINK_TTL_MS / 1000}`,
    );
    expect(imageOfAttachmentId(PICTURE)).toEqual({
      threadId: "thr1",
      messageId: "msg-1",
      index: 0,
    });
  });

  it("serves a thread's file as it is to whoever may read the thread, a piece at a time when asked", async () => {
    const { serve, linkFor, readers } = world();
    const url = await linkFor("file", "thr1", UPLOAD);
    const whole = await serve(url);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-type")).toBe("video/mp4");
    expect(whole.headers.get("content-disposition")).toBe(
      `inline; filename="clip one.mp4"; filename*=UTF-8''clip%20one.mp4`,
    );
    expect(whole.headers.get("accept-ranges")).toBe("bytes");
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(CLIP);

    const piece = await serve(url, { headers: { range: "bytes=2-5" } });
    expect(piece.status).toBe(206);
    expect(piece.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(new Uint8Array(await piece.arrayBuffer())).toEqual(
      CLIP.subarray(2, 6),
    );
    expect(
      (await serve(url, { headers: { range: "bytes=-3" } })).headers.get(
        "content-range",
      ),
    ).toBe("bytes 7-9/10");
    expect(
      (await serve(url, { headers: { range: "bytes=8-" } })).headers.get(
        "content-range",
      ),
    ).toBe("bytes 8-9/10");
    expect((await serve(url, { headers: { range: "bytes=10-" } })).status).toBe(
      416,
    );

    readers.delete("ada");
    expect((await serve(url)).status).toBe(404);
  });

  it("serves an upload that waits for its message to its uploader, until its own time is up", async () => {
    const { serve, linkFor, later } = world();
    const url = await linkFor("upload", UPLOAD_LINK_THREAD, UPLOAD);
    const response = await serve(url);
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(CLIP);
    // Kept by the browser no longer than the upload is, though the link lasts longer.
    expect(response.headers.get("cache-control")).toBe("private, max-age=120");
    later(120_000);
    expect((await serve(url)).status).toBe(404);
  });

  it("serves a picture on a machine, kept only for a moment, and not once the reader may not read", async () => {
    const { serve, linkFor, readers } = world();
    const url = await linkFor("media", "thr1", "/tmp/shot.png");
    const response = await serve(url);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("content-disposition")).toBe(
      `inline; filename="shot.png"; filename*=UTF-8''shot.png`,
    );
    // The file may be written again under the same name.
    expect(response.headers.get("cache-control")).toBe("private, max-age=60");
    expect(
      (await serve(await linkFor("media", "thr1", "/tmp/none.png"))).status,
    ).toBe(404);
    expect(new URL(url, ORIGIN).pathname).not.toContain("%2F");
    const forged = url.replace(
      written("/tmp/shot.png"),
      written("/tmp/other.png"),
    );
    expect((await serve(forged)).status).toBe(404);
    readers.delete("ada");
    expect((await serve(url)).status).toBe(404);
  });

  it("reads a path the client joined to the thread's place on the machine the place names", () => {
    expect(mediaPlaceOf("thr1", "/tmp/shot.png")).toEqual({
      path: "/tmp/shot.png",
    });
    expect(
      mediaPlaceOf("thr1", "dc://thr1/bee/home/ada/app/shots/one.PNG"),
    ).toEqual({
      machine: "bee",
      path: "/home/ada/app/shots/one.PNG",
    });
    // A place that is the machine's home.
    expect(mediaPlaceOf("thr1", "dc://thr1/my%20box/~/shot.jpg")).toEqual({
      machine: "my box",
      path: "~/shot.jpg",
    });
    expect(mediaPlaceOf("thr1", "dc://thr2/bee/tmp/shot.png")).toBeUndefined();
  });

  it("reads a large file a piece at a time as it is sent, and none of it for HEAD", async () => {
    const size = 3 * FILE_PIECE_BYTES + 12_345;
    const pieces: number[] = [];
    const file: StoredFile = {
      size,
      read: async (start, end) => {
        pieces.push(end - start + 1);
        const bytes = new Uint8Array(end - start + 1);
        for (let at = 0; at < bytes.length; at++)
          bytes[at] = (start + at) % 251;
        return bytes;
      },
      mimeType: "video/mp4",
    };
    const whole = fileResponse(file, null, 60);
    expect(pieces).toEqual([]);
    expect(whole.headers.get("content-length")).toBe(String(size));
    const body = new Uint8Array(await whole.arrayBuffer());
    expect(body.length).toBe(size);
    expect(body.every((byte, at) => byte === at % 251)).toBe(true);
    expect(Math.max(...pieces)).toBeLessThanOrEqual(FILE_PIECE_BYTES);
    pieces.length = 0;
    const range = fileResponse(
      file,
      `bytes=1000-${2 * FILE_PIECE_BYTES + 999}`,
      60,
    );
    expect(range.status).toBe(206);
    const ranged = new Uint8Array(await range.arrayBuffer());
    expect(ranged.length).toBe(2 * FILE_PIECE_BYTES);
    expect(ranged[0]).toBe(1000 % 251);
    expect(pieces).toEqual([FILE_PIECE_BYTES, FILE_PIECE_BYTES]);
  });

  it("only ever hands over as a download what could run in the app's origin", () => {
    const page = fileResponse(
      bytesFile(CLIP, "text/html; charset=utf-8", "a.html"),
      null,
      60,
    );
    expect(page.headers.get("content-type")).toBe("application/octet-stream");
    expect(page.headers.get("content-disposition")).toBe(
      `attachment; filename="a.html"; filename*=UTF-8''a.html`,
    );
    expect(page.headers.get("content-security-policy")).toBe(
      "default-src 'none'; sandbox",
    );
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    const drawing = fileResponse(bytesFile(CLIP, "image/svg+xml"), null, 60);
    // With no name of its own, one is made up from what it is.
    expect(drawing.headers.get("content-disposition")).toBe(
      `attachment; filename="file.svg"; filename*=UTF-8''file.svg`,
    );
    expect(
      fileResponse(bytesFile(CLIP, "image/png"), null, 60).headers.get(
        "content-disposition",
      ),
    ).toBe(`inline; filename="file.png"; filename*=UTF-8''file.png`);
  });
});
