import type {
  ToolExecutionApi,
  ToolExecutionResult,
} from "@bb-box/agents-plugin/agent";
import {
  IMAGE_MAX_EDGE,
  IMAGE_MAX_PIXELS,
  type ImageLimits,
} from "@bb-box/agents-protocol";
import type { Sandbox } from "@bb-box/agents-sandbox";
import type { Context } from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";

/**
 * The pictures `read` has the machine prepare: the formats its daemon decodes. Others (WebP, GIF)
 * are read as they are, as is a picture whose name does not say what it is.
 */
export const PREPARED_IMAGE_FILE = /\.(?:png|jpe?g)$/i;

/** Spaces a model writes for a plain one, and the `@` it puts before a path: as `read` takes them. */
const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

/** pi-durable's default limit on a picture's base64, below Anthropic's 5 MB. */
const DEFAULT_MAX_BASE64 = 4.5 * 1024 * 1024;

/**
 * The file `read` would open for `path` (with its spaces made plain): the first of the names a
 * model may mean that is there, as pi-durable's `resolveReadToolPath` tries them. macOS names a
 * screenshot "Screenshot … at 9.41.07\u202FPM.png", with a narrow no-break space a model writes
 * as a plain one, and that is how it is asked for once spaces are made plain: the picture was
 * then not found here, and `read`, which did find it, refused it as too large to send.
 */
async function readToolPath(
  env: ExecutionEnv,
  path: string,
  context: Context,
): Promise<string | undefined> {
  const absolute = await env.absolutePath(path, context);
  if (!absolute.ok) return undefined;
  const resolved = absolute.value;
  const variants = [
    resolved,
    resolved.replace(/ (AM|PM)\./gi, "\u202F$1."),
    resolved.normalize("NFD"),
    resolved.replace(/'/g, "\u2019"),
    resolved.normalize("NFD").replace(/'/g, "\u2019"),
  ];
  for (const variant of new Set(variants)) {
    const found = await env.exists(variant, context);
    if (found.ok && found.value) return variant;
  }
  return resolved;
}

/**
 * What the conversation's model takes, as pi-durable's `read` works it out: whether it sees
 * pictures, and how large. A model that cannot be found counts as one that sees them.
 */
async function imageModel(
  api: ToolExecutionApi,
  context: Context,
): Promise<{ vision: boolean; limits: ImageLimits }> {
  const ref = (await api.agent(context)).model;
  const model =
    ref === undefined
      ? undefined
      : api.models.getModel(ref.provider, ref.modelId);
  const resize = (
    model as
      | {
          inputLimits?: {
            images?: { resize?: Record<string, number | undefined> };
          };
        }
      | undefined
  )?.inputLimits?.images?.resize;
  return {
    vision: model?.input.includes("image") ?? true,
    limits: {
      maxEdge: Math.min(
        IMAGE_MAX_EDGE,
        resize?.maxWidth ?? Infinity,
        resize?.maxHeight ?? Infinity,
      ),
      maxPixels: IMAGE_MAX_PIXELS,
      maxBytes: Math.floor(((resize?.maxBytes ?? DEFAULT_MAX_BASE64) / 4) * 3),
    },
  };
}

/**
 * `read` of a picture, prepared on the machine it is on so that the thread is sent and keeps no
 * more of it than its model can see: scaled to what the provider would scale it to, and as a
 * JPEG where that is smaller (`@bb-box/agents-computers`' `prepareImage`). The result is the one
 * pi-durable's `read` gives, with the same notes about what was done.
 *
 * Undefined, for `read` to do as it always has, where the file is not a PNG or JPEG by its name,
 * the model does not look at pictures, the machine cannot prepare them (a daemon from before it
 * could, a sandbox not reached through one), or anything goes wrong on the way: `read` then says
 * what, in its own words.
 */
export async function readPreparedImage(
  args: { path?: unknown },
  env: ExecutionEnv,
  sandbox: Sandbox,
  api: ToolExecutionApi,
  context: Context,
): Promise<ToolExecutionResult | undefined> {
  const readImage = sandbox.fs.readImage;
  if (readImage === undefined || typeof args.path !== "string")
    return undefined;
  const spaced = args.path.replace(UNICODE_SPACES, " ");
  const path = spaced.startsWith("@") ? spaced.slice(1) : spaced;
  if (!PREPARED_IMAGE_FILE.test(path)) return undefined;
  try {
    const { vision, limits } = await imageModel(api, context);
    if (!vision) return undefined;
    const absolute = await readToolPath(env, path, context);
    if (absolute === undefined) return undefined;
    const image = await readImage.call(sandbox.fs, absolute, limits);
    if (image === undefined) return undefined;
    const notes = [`Read image file [${image.mimeType}].`];
    if (image.from.mimeType !== image.mimeType) {
      notes.push(`Converted from ${image.from.mimeType} to ${image.mimeType}.`);
    }
    if (
      image.from.width !== image.width ||
      image.from.height !== image.height
    ) {
      const scale = (image.from.width / image.width).toFixed(2);
      notes.push(
        `Resized from ${image.from.width}x${image.from.height} to ${image.width}x${image.height}. Multiply coordinates by ${scale} to map them to the original.`,
      );
    }
    return {
      output: [{ type: "image", data: image.data, mimeType: image.mimeType }],
      diagnostics: [
        { severity: "info", code: "image", message: notes.join(" ") },
      ],
    };
  } catch {
    return undefined;
  }
}
