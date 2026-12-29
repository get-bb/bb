import type { Message } from "@earendil-works/pi-ai";
import { PNG as Png } from "pngjs";
import { describe, expect, it } from "vitest";
import {
  markerOf,
  messageOf,
  pictureOfMarker,
  PICTURES_PER_MESSAGE,
  pictureType,
  picturesLeftOut,
  shapeRequest,
  textOf,
  type MessageArgs,
  type PictureRef,
} from "./attachments.js";
import { createPictureShrinker } from "./picture-shrinker.js";
import { imageHeader, IMAGE_MAX_EDGE, IMAGE_MAX_PIXELS } from "./pictures.js";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function bytesOf(head: readonly number[], size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(head, 0);
  return bytes;
}

function noisePng(width: number, height: number): Uint8Array {
  const png = new Png({ width, height });
  let seed = 7;
  for (let index = 0; index < png.data.length; index++) {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
    png.data[index] = index % 4 === 3 ? 255 : (seed >>> 16) & 255;
  }
  return new Uint8Array(Png.sync.write(png));
}

interface Kept {
  name: string;
  mimeType: string | null;
  bytes: Uint8Array;
}

function attachedFiles(
  files: Record<string, { name: string; bytes: Uint8Array }>,
  overrides: Partial<MessageArgs> = {},
): MessageArgs & { kept: Kept[] } {
  const kept: Kept[] = [];
  return {
    kept,
    read: async ({ path, length }) => {
      const file = files[path];
      if (file === undefined) {
        throw new Error("Attachment not found");
      }
      return {
        name: file.name,
        mimeType: null,
        sizeBytes: file.bytes.length,
        bytes:
          length === undefined ? file.bytes : file.bytes.subarray(0, length),
      };
    },
    write: async (request) => {
      kept.push(request);
      return { path: `agent/${request.name}` };
    },
    shrink: createPictureShrinker(undefined).shrink,
    sight: {
      sees: true,
      modelName: "Echo",
      limits: {
        maxEdge: IMAGE_MAX_EDGE,
        maxPixels: IMAGE_MAX_PIXELS,
        maxBytes: 60_000,
      },
    },
    ...overrides,
  };
}

function user(content: Message["content"]): Message {
  return { role: "user", content, timestamp: 0 } as Message;
}

describe("attachments of a message to bb harness", () => {
  it("knows a picture by its bytes, not its name or declared type", () => {
    expect(pictureType(bytesOf(PNG, 16))).toBe("image/png");
    expect(pictureType(bytesOf([0xff, 0xd8, 0xff], 16))).toBe("image/jpeg");
    expect(pictureType(bytesOf([0x47, 0x49, 0x46, 0x38], 16))).toBe(
      "image/gif",
    );
    const webp = bytesOf([0x52, 0x49, 0x46, 0x46], 16);
    webp.set([0x57, 0x45, 0x42, 0x50], 8);
    expect(pictureType(webp)).toBe("image/webp");
    expect(pictureType(bytesOf([0x42, 0x4d], 16))).toBeNull();
    expect(pictureType(new Uint8Array())).toBeNull();
  });

  it("takes text only when it is UTF-8 with no NUL", () => {
    expect(textOf(new TextEncoder().encode("héllo\n"))).toBe("héllo\n");
    expect(textOf(new Uint8Array([0xff, 0xfe, 0x00]))).toBeNull();
    expect(textOf(new Uint8Array([0x61, 0x00, 0x62]))).toBeNull();
  });

  it("writes and reads back a picture's reference, and reads nothing else as one", () => {
    const picture: PictureRef = {
      path: "a-1.png",
      name: "a.png",
      mimeType: "image/png",
      sizeBytes: 12,
    };
    expect(pictureOfMarker(markerOf(picture))).toEqual(picture);
    expect(pictureOfMarker("[bb picture {}]")).toBeNull();
    expect(pictureOfMarker("[bb picture not json]")).toBeNull();
    expect(pictureOfMarker(`say ${markerOf(picture)}`)).toBeNull();
  });

  it("says when a file could not be read, an address it does not fetch, and a file on a machine", async () => {
    const message = await messageOf(
      [
        { type: "localFile", path: "gone.txt", name: "gone.txt" },
        { type: "image", url: "https://example.com/a.png" },
        { type: "localFile", path: "/home/me/a.log", hostId: "host_1" },
      ],
      attachedFiles({}),
    );
    expect(message.content).toEqual([
      {
        type: "text",
        text: [
          "Attached to this message:",
          "- gone.txt: attached, but bb could not read it (Attachment not found).",
          "- A picture at https://example.com/a.png: not shown; it was given as an address, which bb does not fetch.",
          "- /home/me/a.log on machine host_1: a file on a machine, not attached; read it there.",
          "`save_attachment` puts an attached file on a machine, by its id.",
        ].join("\n"),
      },
    ]);
    expect(message.warnings).toEqual([
      {
        summary: "gone.txt was not shown to the model",
        details: "bb could not read it: Attachment not found",
      },
    ]);
  });

  it("shows a picture given inline as a data address, within the limits", async () => {
    const data = Buffer.from(bytesOf(PNG, 30)).toString("base64");
    const message = await messageOf(
      [{ type: "image", url: `data:image/png;base64,${data}` }],
      attachedFiles({}),
    );
    expect(message.content).toEqual([
      { type: "image", mimeType: "image/png", data },
      expect.objectContaining({
        text: expect.stringContaining(
          "- A picture given inline (image/png, 30 bytes): shown above as a picture.",
        ),
      }),
    ]);
  });

  it("tells the model how to look at a stored picture past the most a message shows", async () => {
    const small = noisePng(4, 3);
    const paths = Array.from(
      { length: PICTURES_PER_MESSAGE + 1 },
      (_, index) => `projects/p/${index + 1}.png`,
    );
    const message = await messageOf(
      [
        ...paths.map((path) => ({ type: "localImage" as const, path })),
        {
          type: "image",
          url: `data:image/png;base64,${Buffer.from(small).toString("base64")}`,
        },
      ],
      attachedFiles(
        Object.fromEntries(
          paths.map((path) => [path, { name: path, bytes: small }]),
        ),
      ),
    );
    const blocks = message.content as { type: string; text?: string }[];
    expect(
      blocks.filter((block) => pictureOfMarker(block.text ?? "") !== null),
    ).toHaveLength(PICTURES_PER_MESSAGE);
    expect(message.warnings).toHaveLength(2);
    const lines = (blocks.at(-1)?.text ?? "").split("\n");
    expect(lines.find((line) => line.includes(`id ${paths.at(-1)}:`))).toMatch(
      /not shown.*`save_attachment` with its id.*`read`/u,
    );
    const inline = lines.find((line) => line.includes("given inline"));
    expect(inline).toContain("not shown");
    expect(inline).not.toContain("save_attachment");
  });

  it("makes an attached picture over the limit smaller, keeps the smaller copy with the thread, and gives the model that copy", async () => {
    const photo = noisePng(400, 300);
    expect(photo.length).toBeGreaterThan(60_000);
    const files = attachedFiles({
      "projects/p/photo.png": { name: "photo.png", bytes: photo },
    });
    const message = await messageOf(
      [{ type: "localImage", path: "projects/p/photo.png" }],
      files,
    );

    const [copy] = files.kept;
    expect(files.kept).toHaveLength(1);
    expect(copy?.name).toBe("photo-smaller.jpg");
    expect(copy?.mimeType).toBe("image/jpeg");
    expect(copy?.bytes.length).toBeLessThanOrEqual(60_000);
    const header = imageHeader(copy?.bytes ?? new Uint8Array());
    expect(header?.mimeType).toBe("image/jpeg");
    expect(message.content).toEqual([
      {
        type: "text",
        text: markerOf({
          path: "agent/photo-smaller.jpg",
          name: "photo.png",
          mimeType: "image/jpeg",
          sizeBytes: copy?.bytes.length ?? 0,
        }),
      },
      expect.objectContaining({
        text: expect.stringContaining(
          `- photo.png (image/png, ${(photo.length / 1_000).toFixed(1)} KB), id projects/p/photo.png: shown above as a picture, made smaller to ${header?.width}x${header?.height} (image/jpeg, `,
        ),
      }),
    ]);
    expect(message.warnings).toEqual([]);
  });

  it("makes a picture given inline over the limit smaller in the message itself", async () => {
    const photo = noisePng(400, 300);
    const message = await messageOf(
      [
        {
          type: "image",
          url: `data:image/png;base64,${Buffer.from(photo).toString("base64")}`,
        },
      ],
      attachedFiles({}),
    );
    const [shown] = message.content as {
      type: string;
      mimeType?: string;
      data?: string;
    }[];
    expect(shown?.type).toBe("image");
    expect(shown?.mimeType).toBe("image/jpeg");
    expect(Buffer.from(shown?.data ?? "", "base64").length).toBeLessThanOrEqual(
      60_000,
    );
    expect(message.warnings).toEqual([]);
  });

  it("says why a picture over the limit is not shown when it cannot be made smaller", async () => {
    const GIF = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61];
    const files = attachedFiles({
      "projects/p/moving.gif": {
        name: "moving.gif",
        bytes: bytesOf(GIF, 70_000),
      },
      "projects/p/broken.png": {
        name: "broken.png",
        bytes: bytesOf(PNG, 70_000),
      },
    });
    const message = await messageOf(
      [
        { type: "localImage", path: "projects/p/moving.gif" },
        { type: "localImage", path: "projects/p/broken.png" },
      ],
      files,
    );
    expect(files.kept).toEqual([]);
    const said = JSON.stringify(message.content);
    expect(said).toContain(
      "moving.gif (image/gif, 70.0 KB), id projects/p/moving.gif: a picture, not shown, because it is over 60.0 KB and a GIF is not made smaller.",
    );
    expect(said).toContain(
      "broken.png (image/png, 70.0 KB), id projects/p/broken.png: a picture, not shown, because it is over 60.0 KB and it could not be decoded and made small enough; the file may be damaged.",
    );
    expect(message.warnings).toEqual([
      {
        summary: "moving.gif was not shown to the model",
        details:
          "It is 70.0 KB, over the 60.0 KB a picture can be, and a GIF is not made smaller. The model was told of it as a file.",
      },
      {
        summary: "broken.png was not shown to the model",
        details:
          "It is 70.0 KB, over the 60.0 KB a picture can be, and it could not be decoded and made small enough; the file may be damaged. The model was told of it as a file.",
      },
    ]);
  });

  it("drops the oldest pictures past the high mark down to the low mark, and only ever more of them as a thread grows", () => {
    const limits = { highBytes: 10, lowBytes: 4, highCount: 3, lowCount: 2 };
    expect(picturesLeftOut([3, 3, 3], limits)).toBe(0);
    expect(picturesLeftOut([3, 3, 3, 3], limits)).toBe(3);
    expect(picturesLeftOut([3, 3, 3, 3, 3], limits)).toBe(3);
    expect(picturesLeftOut([1, 1, 1, 1], limits)).toBe(2);
    expect(picturesLeftOut([20], limits)).toBe(0);
    let before = 0;
    const sizes: number[] = [];
    for (let index = 0; index < 40; index++) {
      sizes.push((index % 5) + 1);
      const now = picturesLeftOut(sizes, limits);
      expect(now).toBeGreaterThanOrEqual(before);
      before = now;
    }
  });

  it("leaves a wide attachment out of a long Claude history, not out of storage", async () => {
    const file = Png.sync.write(new Png({ width: 3200, height: 128 }));
    const marker = markerOf({
      name: "chart.png",
      path: "chart.png",
      sizeBytes: file.length,
      mimeType: "image/png",
    });
    const chart = user([{ type: "text", text: marker }]);
    const tiny = Png.sync.write(new Png({ width: 8, height: 8 }));
    const earlier = Array.from({ length: 20 }, () =>
      user([
        { type: "image", mimeType: "image/png", data: tiny.toString("base64") },
      ]),
    );
    const history = [...earlier, chart];
    const options = {
      sees: true,
      api: "anthropic-messages",
      read: async () => file,
    };
    const next = user("Continue.");
    const request = await shapeRequest([...history, next], options);
    expect(request.at(-1)).toBe(next);
    expect(request.slice(0, 20)).toEqual(earlier);
    expect(request.at(-2)?.content).toEqual([
      {
        type: "text",
        text: expect.stringMatching(/chart.png.*3200x128.*3000/),
      },
    ]);
    expect(await shapeRequest(history, options)).toEqual(request.slice(0, -1));
    expect(chart.content).toEqual([{ type: "text", text: marker }]);
    const original = [
      { type: "image", mimeType: "image/png", data: file.toString("base64") },
    ];
    const other = await shapeRequest(history, {
      ...options,
      api: "openai-responses",
    });
    expect(other.at(-1)?.content).toEqual(original);
    const pruned = await shapeRequest(history, {
      ...options,
      limits: {
        highCount: 20,
        lowCount: 10,
        highBytes: 100000,
        lowBytes: 50000,
      },
    });
    expect(pruned.at(-1)?.content).toEqual(original);
  });

  it("checks inline height and allows the exact Claude edge limit", async () => {
    const inline = (height: number) =>
      user([
        {
          type: "image",
          mimeType: "image/png",
          data: Png.sync
            .write(new Png({ width: 4, height }))
            .toString("base64"),
        },
      ]);
    const fits = inline(3000);
    const options = {
      sees: true,
      api: "anthropic-messages",
      read: async () => {
        throw new Error("unexpected read");
      },
    };
    const small = await shapeRequest([inline(8001)], options);
    expect(small[0]?.content).toEqual([
      { type: "text", text: expect.stringContaining("4x8001") },
    ]);
    const messages = [...Array<Message>(20).fill(fits), inline(3001)];
    const shaped = await shapeRequest(messages, options);
    expect(shaped[0]).toBe(fits);
    expect(shaped.at(-1)?.content).toEqual([
      { type: "text", text: expect.stringContaining("4x3001") },
    ]);
  });

  it("turns a picture's reference into the picture when the request is built, and into words for a model that cannot see or one left out", async () => {
    const reference = (path: string): PictureRef => ({
      path,
      name: path,
      mimeType: "image/png",
      sizeBytes: 6,
    });
    const messages = [
      user([
        { type: "text", text: "look" },
        { type: "text", text: markerOf(reference("one.png")) },
      ]),
      user([{ type: "text", text: markerOf(reference("two.png")) }]),
    ];
    const read = async (path: string) => new TextEncoder().encode(path);
    const seen = await shapeRequest(messages, { sees: true, read });
    expect(seen[0]?.content).toEqual([
      { type: "text", text: "look" },
      {
        type: "image",
        mimeType: "image/png",
        data: Buffer.from("one.png").toString("base64"),
      },
    ]);
    const blind = await shapeRequest(messages, { sees: false, read });
    expect(blind[1]?.content).toEqual([
      {
        type: "text",
        text: "[The picture two.png (image/png, 6 bytes) was attached here. The model in use cannot see pictures, so it is not shown.]",
      },
    ]);
    const small = await shapeRequest(messages, {
      sees: true,
      read,
      limits: { highBytes: 10, lowBytes: 8, highCount: 9, lowCount: 9 },
    });
    expect(small[0]?.content).toEqual([
      { type: "text", text: "look" },
      {
        type: "text",
        text: "[The picture one.png (image/png, 6 bytes) was here. It is left out of this request to keep the request small; what was said about it still stands.]",
      },
    ]);
    expect(small[1]?.content).toEqual([
      expect.objectContaining({ type: "image" }),
    ]);
    const missing = await shapeRequest(messages.slice(1), {
      sees: true,
      read: () => Promise.reject(new Error("Attachment not found")),
    });
    expect(missing[0]?.content).toEqual([
      {
        type: "text",
        text: "[The picture two.png (image/png, 6 bytes) was attached here, but bb could not read it: Attachment not found]",
      },
    ]);
    const plain = [user("no pictures")];
    expect(await shapeRequest(plain, { sees: true, read })).toBe(plain);
  });
});
