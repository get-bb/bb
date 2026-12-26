import type { Context } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai/models";
import {
  NestedCallDoc,
  type ModelRef,
  type ToolExecutionApi,
  type ToolExecutionResult,
} from "@earendil-works/pi-durable";
import {
  PICTURE_MAX_BYTES,
  PICTURES_PER_MESSAGE,
  sizeText,
} from "./attachments.js";
import {
  IMAGE_MAX_EDGE,
  IMAGE_MAX_PIXELS,
  type ImageLimits,
} from "./pictures.js";
import { PICTURE_NAMES_DETAIL } from "./shown-pictures.js";

export const READ_TOOL = "read";
export const PICTURE_DETAIL = "picture";

export interface PictureSight {
  sees: boolean;
  modelName: string;
  limits: ImageLimits;
}

export interface ReadPicture {
  path: string;
  bytes: number;
  mimeType: string;
  width: number | null;
  height: number | null;
  shown: {
    data: string;
    mimeType: string;
    width: number;
    height: number;
  } | null;
  refusal: string | null;
}

export type PictureSummary = {
  mimeType: string;
  width: number | null;
  height: number | null;
  bytes: number;
  shown: boolean;
};

interface ShownPicture {
  label: string;
  data: string;
  mimeType: string;

  name: string | null;
}

export function pictureSight(
  models: Models,
  model: ModelRef | undefined,
): PictureSight {
  const found =
    model === undefined
      ? undefined
      : models.getModel(model.provider, model.modelId);
  const resize = found?.inputLimits?.images?.resize;
  return {
    sees: found === undefined || found.input.includes("image"),
    modelName: found?.name ?? model?.modelId ?? "The model in use",
    limits: {
      maxEdge: Math.min(
        IMAGE_MAX_EDGE,
        resize?.maxWidth ?? Infinity,
        resize?.maxHeight ?? Infinity,
      ),
      maxPixels: IMAGE_MAX_PIXELS,
      maxBytes: Math.min(
        PICTURE_MAX_BYTES,
        resize?.maxBytes === undefined
          ? Infinity
          : Math.floor((resize.maxBytes / 4) * 3),
      ),
    },
  };
}

export async function sightOf(
  api: Pick<ToolExecutionApi, "agent" | "models">,
  context: Context,
): Promise<PictureSight> {
  return pictureSight(api.models, (await api.agent(context)).model);
}

function dimensions(width: number | null, height: number | null): string {
  return width === null || height === null ? "" : `, ${width}x${height}`;
}

function described(picture: ReadPicture): string {
  return `${picture.mimeType}${dimensions(picture.width, picture.height)}, ${sizeText(picture.bytes)}`;
}

export function pictureNote(
  picture: ReadPicture,
  machineName: string,
  sight: PictureSight,
  nested: boolean,
): string {
  const where = `${picture.path} on ${machineName}`;
  if (picture.shown === null) {
    if (picture.refusal !== null) {
      return `${where} is a picture (${described(picture)}), not shown: ${picture.refusal}`;
    }
    return `${where} is a picture (${described(picture)}). ${sight.modelName} cannot see pictures, so it is not shown.`;
  }
  const shown = picture.shown;
  const notes = [`Read image file ${where} [${shown.mimeType}].`];
  if (shown.mimeType !== picture.mimeType) {
    notes.push(`Converted from ${picture.mimeType} to ${shown.mimeType}.`);
  }
  if (
    picture.width !== null &&
    picture.height !== null &&
    (picture.width !== shown.width || picture.height !== shown.height)
  ) {
    notes.push(
      `Resized from ${picture.width}x${picture.height} to ${shown.width}x${shown.height}. Multiply coordinates by ${(picture.width / shown.width).toFixed(2)} to map them to the original.`,
    );
  }
  if (nested) {
    notes.push(
      `The picture is shown to the model after the script's output (at most ${PICTURES_PER_MESSAGE} a script).`,
    );
  }
  return notes.join(" ");
}

export function pictureSummary(picture: ReadPicture): PictureSummary {
  return {
    mimeType: picture.mimeType,
    width: picture.width,
    height: picture.height,
    bytes: picture.bytes,
    shown: picture.shown !== null,
  };
}

export function pictureResult(args: {
  picture: ReadPicture;
  machineName: string;
  sight: PictureSight;
  nested: boolean;
}): ToolExecutionResult {
  const { picture, machineName, sight, nested } = args;
  const note = pictureNote(picture, machineName, sight, nested);
  const shown = picture.shown;
  const details = {
    machine: machineName,
    path: picture.path,
    ...(shown !== null && nested
      ? {
          [PICTURE_DETAIL]: {
            label: pictureNote(picture, machineName, sight, false),
            data: shown.data,
            mimeType: shown.mimeType,
            name: picture.path,
          },
        }
      : {}),
    ...(shown !== null && !nested
      ? { [PICTURE_NAMES_DETAIL]: [picture.path] }
      : {}),
  };
  return {
    output: [
      { type: "text", text: note },
      ...(shown !== null && !nested
        ? [
            {
              type: "image" as const,
              data: shown.data,
              mimeType: shown.mimeType,
            },
          ]
        : []),
    ],
    structuredOutput: {
      path: picture.path,
      content: note,
      truncated: false,
      next_offset: null,
      picture: pictureSummary(picture),
    },
    ...(picture.refusal === null ? {} : { isError: true }),
    details,
  };
}

function shownPictureOf(details: unknown): ShownPicture | undefined {
  if (typeof details !== "object" || details === null) {
    return undefined;
  }
  const picture = (details as Record<string, unknown>)[PICTURE_DETAIL];
  if (typeof picture !== "object" || picture === null) {
    return undefined;
  }
  const { label, data, mimeType, name } = picture as Record<string, unknown>;
  return typeof label === "string" &&
    typeof data === "string" &&
    typeof mimeType === "string"
    ? { label, data, mimeType, name: typeof name === "string" ? name : null }
    : undefined;
}

export function withoutPictureData(details: unknown): unknown {
  if (shownPictureOf(details) === undefined) {
    return details;
  }
  const rest = { ...(details as Record<string, unknown>) };
  delete rest[PICTURE_DETAIL];
  return rest;
}

function readCallsOf(details: unknown): number[] {
  const calls =
    typeof details === "object" && details !== null
      ? (details as { calls?: unknown }).calls
      : undefined;
  if (!Array.isArray(calls)) {
    return [];
  }
  return calls.flatMap((call: unknown) => {
    if (typeof call !== "object" || call === null) {
      return [];
    }
    const { id, name, status } = call as Record<string, unknown>;
    return typeof id === "number" && name === READ_TOOL && status === "ok"
      ? [id]
      : [];
  });
}

export async function withScriptPictures(
  result: ToolExecutionResult,
  api: Pick<ToolExecutionApi, "snapshot" | "taskId">,
  context: Context,
): Promise<ToolExecutionResult> {
  const ids = readCallsOf(result.details);
  if (ids.length === 0) {
    return result;
  }
  const pictures: ShownPicture[] = [];
  for (const id of ids) {
    const stored = await api.snapshot(
      NestedCallDoc,
      api.taskId,
      `c${id}`,
      context,
    );
    const picture = shownPictureOf(stored?.result?.details);
    if (picture !== undefined) {
      pictures.push(picture);
    }
  }
  if (pictures.length === 0) {
    return result;
  }
  const shown = pictures.slice(0, PICTURES_PER_MESSAGE);
  const left = pictures.length - shown.length;
  const details = result.details;
  return {
    ...result,
    ...(typeof details === "object" &&
    details !== null &&
    !Array.isArray(details)
      ? {
          details: {
            ...details,
            [PICTURE_NAMES_DETAIL]: shown.map((picture) => picture.name ?? ""),
          },
        }
      : {}),
    output: [
      ...(result.output ?? []),
      ...shown.flatMap((picture) => [
        { type: "text" as const, text: `\n${picture.label}` },
        {
          type: "image" as const,
          data: picture.data,
          mimeType: picture.mimeType,
        },
      ]),
      ...(left === 0
        ? []
        : [
            {
              type: "text" as const,
              text: `\n${left} more picture${left === 1 ? "" : "s"} read by the script ${left === 1 ? "is" : "are"} not shown: a script shows at most ${PICTURES_PER_MESSAGE}. Read ${left === 1 ? "it" : "them"} in another script.`,
            },
          ]),
    ],
  };
}
