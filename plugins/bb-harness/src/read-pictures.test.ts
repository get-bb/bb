import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import { PNG } from "pngjs";
import { startHost, type HostClient } from "@get-bb/plugin/testing/host";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import host from "../host.js";
import { PICTURE_MAX_BYTES, PICTURES_PER_MESSAGE } from "./attachments.js";
import { MachineHost, MAX_READ_CHARS } from "./machine-contract.js";
import {
  PICTURE_DETAIL,
  pictureResult,
  pictureSight,
  withoutPictureData,
  withScriptPictures,
  type PictureSight,
  type ReadPicture,
} from "./read-pictures.js";

const SIGHT: PictureSight = {
  sees: true,
  modelName: "Echo",
  limits: { maxEdge: 1568, maxPixels: 1_150_000, maxBytes: PICTURE_MAX_BYTES },
};

function drawn(width: number, height: number, noise: boolean): Uint8Array {
  const image = new PNG({ width, height });
  let seed = 11;
  for (let at = 0; at < image.data.length; at += 4) {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    image.data[at] = noise ? seed % 256 : 30;
    image.data[at + 1] = noise ? (seed >> 8) % 256 : 90;
    image.data[at + 2] = noise ? (seed >> 16) % 256 : 200;
    image.data[at + 3] = 255;
  }
  return PNG.sync.write(image, { colorType: 2 });
}

const machine = startHost(host);
const read = (
  input: Parameters<HostClient<typeof MachineHost>["read"]>[0],
): Promise<Record<string, unknown>> => machine.service(MachineHost).read(input);

describe("read on the machine", () => {
  let directory: string;
  const small = drawn(40, 30, false);

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "bb-harness-read-pictures-"));
    await writeFile(join(directory, "shot.png"), small);
    await writeFile(join(directory, "shot.txt"), small);
    await writeFile(join(directory, "notes.png"), "these are notes\n");
    await writeFile(join(directory, "large.png"), drawn(2400, 1800, true));
  });

  afterAll(async () => {
    await machine.stop();
    await rm(directory, { recursive: true, force: true });
  });

  it("gives a small picture as it is, told by its bytes and not its name", async () => {
    for (const name of ["shot.png", "shot.txt"]) {
      expect(
        await read({ path: join(directory, name), picture: SIGHT.limits }),
      ).toEqual({
        status: "picture",
        path: join(directory, name),
        bytes: small.length,
        mimeType: "image/png",
        width: 40,
        height: 30,
        shown: {
          data: Buffer.from(small).toString("base64"),
          mimeType: "image/png",
          width: 40,
          height: 30,
        },
        refusal: null,
      });
    }
  });

  it("reads a text file named .png as text", async () => {
    expect(
      await read({ path: join(directory, "notes.png"), picture: SIGHT.limits }),
    ).toMatchObject({
      status: "read",
      content: "these are notes\n",
      truncated: false,
    });
  });

  it("gives a long text file in parts that make up the whole, and says when more follows", async () => {
    const path = join(directory, "long.txt");
    const whole = "0123456789".repeat(MAX_READ_CHARS / 10) + "the end\n";
    await writeFile(path, whole);
    const first = await read({ path });
    expect(first).toMatchObject({ truncated: true, chars: whole.length });
    const second = await read({ path, offset: MAX_READ_CHARS });
    expect(second).toMatchObject({ content: "the end\n", truncated: false });
    expect(`${first.content}${second.content}`).toBe(whole);
  });

  it("makes a large picture fit the limits it is given", async () => {
    const result = await read({
      path: join(directory, "large.png"),
      picture: SIGHT.limits,
    });
    expect(result).toMatchObject({
      status: "picture",
      mimeType: "image/png",
      width: 2400,
      height: 1800,
      shown: { mimeType: "image/jpeg", width: 1238, height: 928 },
      refusal: null,
    });
    const shown = result.shown as { data: string };
    expect(Buffer.from(shown.data, "base64").length).toBeLessThanOrEqual(
      PICTURE_MAX_BYTES,
    );
  });

  it("only describes a picture when no limits are given", async () => {
    for (const picture of [null, undefined]) {
      expect(
        await read({ path: join(directory, "shot.png"), picture }),
      ).toMatchObject({
        status: "picture",
        mimeType: "image/png",
        shown: null,
        refusal: null,
      });
    }
  });
});

const PICTURE: ReadPicture = {
  path: "/home/me/shot.png",
  bytes: 1_500_000,
  mimeType: "image/png",
  width: 2880,
  height: 1800,
  shown: { data: "AAAA", mimeType: "image/jpeg", width: 1440, height: 900 },
  refusal: null,
};

describe("the result of reading a picture", () => {
  it("shows a picture read directly as an image block after its note", () => {
    const result = pictureResult({
      picture: PICTURE,
      machineName: "bee",
      sight: SIGHT,
      nested: false,
    });
    expect(result.output).toEqual([
      {
        type: "text",
        text: "Read image file /home/me/shot.png on bee [image/jpeg]. Converted from image/png to image/jpeg. Resized from 2880x1800 to 1440x900. Multiply coordinates by 2.00 to map them to the original.",
      },
      { type: "image", data: "AAAA", mimeType: "image/jpeg" },
    ]);
    expect(result.details).toEqual({
      machine: "bee",
      path: PICTURE.path,
      pictureNames: [PICTURE.path],
    });
    expect(result.structuredOutput).toMatchObject({
      picture: {
        mimeType: "image/png",
        width: 2880,
        height: 1800,
        bytes: 1_500_000,
        shown: true,
      },
    });
    expect(result.isError).toBeUndefined();
  });

  it("keeps the bytes of a picture read in a script out of what the script gets", () => {
    const result = pictureResult({
      picture: PICTURE,
      machineName: "bee",
      sight: SIGHT,
      nested: true,
    });
    expect(result.output?.map((block) => block.type)).toEqual(["text"]);
    expect(JSON.stringify(result.structuredOutput)).not.toContain("AAAA");
    expect(result.structuredOutput).toMatchObject({
      content: expect.stringContaining("shown to the model after the script"),
    });
    expect(result.details).toMatchObject({
      [PICTURE_DETAIL]: { data: "AAAA", mimeType: "image/jpeg" },
    });
    expect(withoutPictureData(result.details)).toEqual({
      machine: "bee",
      path: PICTURE.path,
    });
  });

  it("tells a model that cannot see pictures in words", () => {
    const result = pictureResult({
      picture: { ...PICTURE, shown: null },
      machineName: "bee",
      sight: { ...SIGHT, sees: false, modelName: "Echo (text only)" },
      nested: false,
    });
    expect(result.output).toEqual([
      {
        type: "text",
        text: "/home/me/shot.png on bee is a picture (image/png, 2880x1800, 1.5 MB). Echo (text only) cannot see pictures, so it is not shown.",
      },
    ]);
    expect(result.structuredOutput).toMatchObject({
      picture: { shown: false },
    });
  });

  it("refuses a picture it could not prepare as an error with its reason", () => {
    const result = pictureResult({
      picture: { ...PICTURE, shown: null, refusal: "It is too large." },
      machineName: "bee",
      sight: SIGHT,
      nested: false,
    });
    expect(result.isError).toBe(true);
    expect(result.output).toEqual([
      {
        type: "text",
        text: "/home/me/shot.png on bee is a picture (image/png, 2880x1800, 1.5 MB), not shown: It is too large.",
      },
    ]);
  });
});

describe("the limits a model's pictures are made to", () => {
  function models(found: unknown): Models {
    return { getModel: () => found } as unknown as Models;
  }

  it("takes the provider's limits where the catalog has them, never more than bb harness's", () => {
    expect(
      pictureSight(
        models({
          name: "Small",
          input: ["text", "image"],
          inputLimits: {
            images: {
              resize: { maxWidth: 1024, maxHeight: 2000, maxBytes: 400_000 },
            },
          },
        }),
        { provider: "p", modelId: "small" },
      ),
    ).toEqual({
      sees: true,
      modelName: "Small",
      limits: { maxEdge: 1024, maxPixels: 1_150_000, maxBytes: 300_000 },
    });
    expect(
      pictureSight(
        models({
          name: "Large",
          input: ["text", "image"],
          inputLimits: { images: { resize: { maxBytes: 50_000_000 } } },
        }),
        { provider: "p", modelId: "large" },
      ).limits,
    ).toEqual({
      maxEdge: 1568,
      maxPixels: 1_150_000,
      maxBytes: PICTURE_MAX_BYTES,
    });
    expect(
      pictureSight(models({ name: "Text", input: ["text"] }), {
        provider: "p",
        modelId: "text",
      }).sees,
    ).toBe(false);
    expect(pictureSight(models(undefined), undefined).sees).toBe(true);
  });
});

describe("the pictures a script read", () => {
  const context = {} as Context;

  function stored(details: unknown) {
    return { result: { details } };
  }

  it("follow the script's output, in call order, at most a message's worth", async () => {
    const calls = Array.from({ length: PICTURES_PER_MESSAGE + 2 }, (_, at) => ({
      id: at + 1,
      name: "read",
      status: "ok",
    }));
    const docs = new Map<string, unknown>(
      calls.map((call) => [
        `c${call.id}`,
        stored({
          [PICTURE_DETAIL]: {
            label: `picture ${call.id}`,
            data: `DATA${call.id}`,
            mimeType: "image/png",
            ...(call.id === 2 ? {} : { name: `/tmp/shot-${call.id}.png` }),
          },
        }),
      ]),
    );
    const api = {
      taskId: "task",
      snapshot: async (_doc: unknown, _task: unknown, key: string) =>
        docs.get(key),
    } as never;
    const result = await withScriptPictures(
      {
        output: [{ type: "text", text: "Script completed" }],
        details: {
          calls: [
            ...calls,
            { id: 99, name: "bash", status: "ok" },
            { id: 100, name: "read", status: "error" },
          ],
        },
      },
      api,
      context,
    );
    const images = (result.output ?? []).filter(
      (block) => block.type === "image",
    );
    expect(images.map((image) => image.data)).toEqual(
      calls.slice(0, PICTURES_PER_MESSAGE).map((call) => `DATA${call.id}`),
    );
    expect(result.output?.at(-1)).toEqual({
      type: "text",
      text: `\n2 more pictures read by the script are not shown: a script shows at most ${PICTURES_PER_MESSAGE}. Read them in another script.`,
    });
    expect(result.details).toMatchObject({
      pictureNames: calls
        .slice(0, PICTURES_PER_MESSAGE)
        .map((call) => (call.id === 2 ? "" : `/tmp/shot-${call.id}.png`)),
    });
  });
});
