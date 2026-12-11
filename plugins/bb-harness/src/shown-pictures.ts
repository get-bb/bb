import {
  hook,
  ToolTask,
  type ConversationId,
  type HookRegistration,
  type JsonObject,
  type ToolExecutionResult,
} from "@earendil-works/pi-durable";
import { PICTURES_PER_MESSAGE } from "./attachments.js";

export const SHOWN_PICTURES_DETAIL = "shownPictures";

export const PICTURE_NAMES_DETAIL = "pictureNames";

export interface ShownPicture {
  path: string;
  mimeType: string;
}

export interface PictureWrite {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface ShownPicturesArgs {
  write(
    conversationId: ConversationId,
    picture: PictureWrite,
  ): Promise<{ path: string }>;
  log(message: string, detail?: unknown): void;
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
};

type OutputBlock = NonNullable<ToolExecutionResult["output"]>[number];
type ImageBlock = Extract<OutputBlock, { type: "image" }>;

function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function namesOf(details: unknown): string[] {
  const names = isRecord(details) ? details[PICTURE_NAMES_DETAIL] : undefined;
  return Array.isArray(names)
    ? names.filter((name): name is string => typeof name === "string")
    : [];
}

export function pictureFileName(
  readName: string | undefined,
  index: number,
  mimeType: string,
): string {
  const base = readName?.replaceAll("\\", "/").split("/").at(-1)?.trim() ?? "";
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return `${stem.length > 0 ? stem : `picture-${index + 1}`}${EXTENSIONS[mimeType] ?? ""}`;
}

export function shownPicturesOf(details: unknown): ShownPicture[] {
  const listed = isRecord(details) ? details[SHOWN_PICTURES_DETAIL] : undefined;
  if (!Array.isArray(listed)) {
    return [];
  }
  return listed.flatMap((entry: unknown) =>
    isRecord(entry) &&
    typeof entry.path === "string" &&
    entry.path.length > 0 &&
    typeof entry.mimeType === "string"
      ? [{ path: entry.path, mimeType: entry.mimeType }]
      : [],
  );
}

export interface PictureCall {
  id: string;
  name: string;
  parent?: unknown;
}

export async function withShownPictures(
  args: ShownPicturesArgs,
  conversationId: ConversationId,
  call: PictureCall,
  result: ToolExecutionResult,
): Promise<ToolExecutionResult | undefined> {
  if (call.parent !== undefined) {
    return undefined;
  }
  const images = (result.output ?? []).filter(
    (block): block is ImageBlock => block.type === "image",
  );
  if (images.length === 0) {
    return undefined;
  }
  if (result.details != null && !isRecord(result.details)) {
    return undefined;
  }
  const details = isRecord(result.details) ? result.details : {};
  const names = namesOf(details);
  const firstRead = images.length - names.length;
  const shown: ShownPicture[] = [];
  for (const [index, image] of images
    .slice(0, PICTURES_PER_MESSAGE)
    .entries()) {
    const name = pictureFileName(
      index >= firstRead ? names[index - firstRead] : undefined,
      index,
      image.mimeType,
    );
    try {
      const kept = await args.write(conversationId, {
        name,
        mimeType: image.mimeType,
        bytes: Buffer.from(image.data, "base64"),
      });
      shown.push({ path: kept.path, mimeType: image.mimeType });
    } catch (error) {
      args.log(
        `a picture of ${call.name} call ${call.id} is not shown to the person`,
        error,
      );
    }
  }
  if (shown.length === 0) {
    return undefined;
  }
  return {
    ...result,
    details: {
      ...details,
      [SHOWN_PICTURES_DETAIL]: shown.map((picture) => ({
        path: picture.path,
        mimeType: picture.mimeType,
      })),
    },
  };
}

export function createShownPictures(args: ShownPicturesArgs): {
  hooks: HookRegistration[];
} {
  return {
    hooks: [
      hook(ToolTask, {
        afterTool: (call, result, api) =>
          withShownPictures(args, api.conversationId, call, result),
      }),
    ],
  };
}
