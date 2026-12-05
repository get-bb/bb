import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import type { ImageLimits } from "@bb-box/agents-protocol";
import {
  fittedSize,
  imageHeader,
  prepareImage,
  type ShrunkImage,
} from "./node-image.ts";

/**
 * For the pictures `prepareImage` cannot decode itself (more than 25 megapixels, or a PNG or JPEG
 * that jpeg-js or pngjs does not read), a program the machine has is asked to make a copy at the
 * size the model is shown, which `prepareImage` then finishes. Whichever of these is there, in
 * this order; none is needed, and without one such a picture is read as it is, as before.
 */
type Tool = {
  readonly program: string;
  /** Whether it turns a picture the way its EXIF says by itself. */
  readonly orients: boolean;
  readonly args: (
    input: string,
    output: string,
    box: { width: number; height: number },
  ) => string[];
};

const IMAGEMAGICK = (program: string): Tool => ({
  program,
  orients: true,
  // `[0]`: the first frame only. `>`: only ever smaller.
  args: (input, output, box) => [
    `${input}[0]`,
    "-auto-orient",
    "-resize",
    `${box.width}x${box.height}>`,
    output,
  ],
});

const TOOLS: readonly Tool[] = [
  IMAGEMAGICK("magick"),
  IMAGEMAGICK("convert"),
  {
    program: "sips",
    orients: false,
    args: (input, output, box) => [
      "-s",
      "format",
      "png",
      "-z",
      String(box.height),
      String(box.width),
      input,
      "--out",
      output,
    ],
  },
  {
    program: "ffmpeg",
    orients: false,
    args: (input, output, box) => [
      "-v",
      "error",
      "-nostdin",
      "-y",
      "-i",
      input,
      "-vf",
      `scale=${box.width}:${box.height}:flags=area`,
      "-frames:v",
      "1",
      "-pix_fmt",
      "rgba",
      output,
    ],
  },
];

/** How long one program is given to make its copy. */
const TOOL_TIMEOUT_MS = 30_000;

const run = (program: string, args: string[]) =>
  new Promise<boolean>((resolve) => {
    execFile(
      program,
      args,
      { timeout: TOOL_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
      (error) => resolve(error === null),
    );
  });

/**
 * `bytes` prepared by `prepareImage`, or where it cannot decode them itself, from a copy made by
 * ImageMagick, `sips` or `ffmpeg`, whichever the machine has. Undefined where it is not a PNG or
 * JPEG, or nothing could make it small enough.
 */
export async function prepareImageWithTools(
  bytes: Uint8Array,
  limits: ImageLimits,
  tools: readonly Tool[] = TOOLS,
): Promise<ShrunkImage | undefined> {
  const prepared = prepareImage(bytes, limits);
  if (prepared !== undefined) return prepared;
  const header = imageHeader(bytes);
  if (header === undefined || header.width === 0 || header.height === 0)
    return undefined;
  const shown =
    header.orientation >= 5
      ? { width: header.height, height: header.width }
      : { width: header.width, height: header.height };
  const target = fittedSize(shown.width, shown.height, limits);
  const from = { mimeType: header.mimeType, ...shown, bytes: bytes.length };
  const dir = await mkdtemp(path.join(tmpdir(), "agents-image-"));
  try {
    const input = path.join(
      dir,
      header.mimeType === "image/png" ? "in.png" : "in.jpg",
    );
    await writeFile(input, bytes);
    for (const tool of tools) {
      // Whether `sips` and `ffmpeg` turn a photo by its EXIF differs between versions: one
      // that needs turning is left to ImageMagick, which is told to.
      if (!tool.orients && header.orientation !== 1) continue;
      const output = path.join(dir, `out-${tool.program}.png`);
      if (!(await run(tool.program, tool.args(input, output, target))))
        continue;
      const copy = await readFile(output).catch(() => undefined);
      if (copy === undefined) continue;
      const made = prepareImage(new Uint8Array(copy), limits, {
        orientation: 1,
        from,
      });
      if (made !== undefined) return made;
    }
    return undefined;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export { TOOLS as IMAGE_TOOLS, type Tool as ImageTool };
