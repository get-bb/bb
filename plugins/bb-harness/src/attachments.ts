import type { Context } from "@earendil-works/chord/context";
import type {
  Api,
  ImageContent,
  Message,
  TextContent,
} from "@earendil-works/pi-ai";
import type { Models } from "@earendil-works/pi-ai/models";
import {
  AgentDoc,
  GenerationTask,
  hook,
  type ConversationId,
  type HookApi,
  type HookRegistration,
  type ModelRef,
  type UserInput,
} from "@earendil-works/pi-durable";
import type {
  ServerBridgeAttachment as Attachment,
  ServerBridgeAttachmentRequest as AttachmentRequest,
  ServerBridgeAttachmentWriteRequest as AttachmentWriteRequest,
  ServerBridgeHost as BridgeHost,
  ServerBridgeTurnStartParams as TurnStartParams,
} from "@get-bb/plugin";
import { pictureType } from "./picture-type.js";
import type { PictureShrinker } from "./picture-shrinker.js";
import {
  MAX_DECODE_PIXELS,
  pictureSize,
  PROVIDER_MAX_EDGE,
  type ShrunkImage,
} from "./pictures.js";
import type { PictureSight } from "./read-pictures.js";

export { pictureType };

export const SAVE_ATTACHMENT_TOOL = "save_attachment";
export const PICTURE_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);
export const PICTURE_MAX_BYTES = 3_538_944;
export const PICTURES_PER_MESSAGE = 8;
export const TEXT_FILE_MAX_BYTES = 100_000;

export interface PictureLimits {
  highBytes: number;
  lowBytes: number;
  highCount: number;
  lowCount: number;
}

export const REQUEST_PICTURES: PictureLimits = {
  highBytes: 12_000_000,
  lowBytes: 4_000_000,
  highCount: 80,
  lowCount: 40,
};

const MARKER_START = "[bb picture ";
const MARKER_END = "]";
const HEAD_BYTES = 16;

type InputItem = TurnStartParams["input"][number];
type Block = TextContent | ImageContent;

export interface PictureRef {
  path: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
}

export interface MessageWarning {
  summary: string;
  details: string;
}

export interface MessageOf {
  content: UserInput;
  warnings: MessageWarning[];
}

export interface ConversationAttachments {
  read(
    conversationId: ConversationId,
    request: Omit<AttachmentRequest, "threadId">,
  ): Promise<Attachment>;

  write(
    conversationId: ConversationId,
    request: Omit<AttachmentWriteRequest, "threadId">,
  ): Promise<{ path: string }>;
}

export interface Attachments extends ConversationAttachments {
  hook: HookRegistration;
  shape(
    messages: readonly Message[],
    api: Pick<HookApi, "conversationId" | "models" | "snapshot">,
    context: Context,
  ): Promise<readonly Message[]>;
  use(host: BridgeHost): void;
  messageFor(params: TurnStartParams, model: ModelRef): Promise<MessageOf>;
}

export function sizeText(bytes: number): string {
  if (bytes < 1_000) {
    return `${bytes} bytes`;
  }
  if (bytes < 1_000_000) {
    return `${(bytes / 1_000).toFixed(1)} KB`;
  }
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function base64Length(bytes: number): number {
  return Math.ceil(bytes / 3) * 4;
}

export function textOf(bytes: Uint8Array): string | null {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.includes("\u0000") ? null : text;
  } catch {
    return null;
  }
}

export function markerOf(picture: PictureRef): string {
  return `${MARKER_START}${JSON.stringify(picture)}${MARKER_END}`;
}

export function pictureOfMarker(text: string): PictureRef | null {
  if (!text.startsWith(MARKER_START) || !text.endsWith(MARKER_END)) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(
      text.slice(MARKER_START.length, -MARKER_END.length),
    );
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }
    const picture = parsed as Partial<PictureRef>;
    return typeof picture.path === "string" &&
      typeof picture.name === "string" &&
      typeof picture.mimeType === "string" &&
      typeof picture.sizeBytes === "number"
      ? (picture as PictureRef)
      : null;
  } catch {
    return null;
  }
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function onMachine(path: string): boolean {
  return /^[\\/]|^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(path);
}

function dataUrlPicture(
  url: string,
): { mimeType: string; data: string } | null {
  const match = /^data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/]+=*)$/u.exec(
    url,
  );
  return match?.[1] === undefined || match[2] === undefined
    ? null
    : { mimeType: match[1], data: match[2] };
}

export interface MessageArgs {
  read(request: Omit<AttachmentRequest, "threadId">): Promise<Attachment>;
  write(
    request: Omit<AttachmentWriteRequest, "threadId">,
  ): Promise<{ path: string }>;
  shrink: PictureShrinker["shrink"];
  sight: PictureSight;
}

interface SmallerCopy {
  path: string;
  shown: ShrunkImage;
}

function smallerName(name: string, mimeType: string): string {
  const stem = name.replace(/\.[^./\\]*$/u, "");
  return `${stem}-smaller.${mimeType === "image/png" ? "png" : "jpg"}`;
}

function madeSmallerText(shown: ShrunkImage): string {
  return `made smaller to ${shown.width}x${shown.height} (${shown.mimeType}, ${sizeText(shown.bytes.length)})`;
}

async function madeSmaller(
  bytes: Uint8Array,
  mimeType: string,
  args: MessageArgs,
): Promise<ShrunkImage | string> {
  if (mimeType !== "image/png" && mimeType !== "image/jpeg") {
    return `a ${mimeType === "image/gif" ? "GIF" : "WebP"} is not made smaller`;
  }
  const size = pictureSize(bytes);
  if (size !== null && size.width * size.height > MAX_DECODE_PIXELS) {
    return `its ${size.width}x${size.height} pixels are more than the ${MAX_DECODE_PIXELS / 1_000_000} million that can be made smaller`;
  }
  try {
    return (
      (await args.shrink(bytes, args.sight.limits)) ??
      "it could not be decoded and made small enough; the file may be damaged"
    );
  } catch (error) {
    return `making it smaller failed (${reasonOf(error)})`;
  }
}

async function smallerCopy(
  path: string,
  name: string,
  mimeType: string,
  args: MessageArgs,
): Promise<SmallerCopy | string> {
  let bytes: Uint8Array;
  try {
    bytes = (await args.read({ path })).bytes;
  } catch (error) {
    return `bb could not read it to make it smaller (${reasonOf(error)})`;
  }
  const shown = await madeSmaller(bytes, mimeType, args);
  if (typeof shown === "string") {
    return shown;
  }
  try {
    const written = await args.write({
      name: smallerName(name, shown.mimeType),
      mimeType: shown.mimeType,
      bytes: shown.bytes,
    });
    return { path: written.path, shown };
  } catch (error) {
    return `its smaller copy could not be kept (${reasonOf(error)})`;
  }
}

export function promptText(input: readonly InputItem[]): string {
  return input
    .flatMap((item) =>
      item.type === "text" && item.text.length > 0 ? [item.text] : [],
    )
    .join("\n\n");
}

export async function messageOf(
  input: readonly InputItem[],
  args: MessageArgs,
): Promise<MessageOf> {
  const text = promptText(input);
  if (input.every((item) => item.type === "text")) {
    return { content: text, warnings: [] };
  }
  const blocks: Block[] = text.length > 0 ? [{ type: "text", text }] : [];
  const { sees, modelName, limits } = args.sight;
  const most = sizeText(limits.maxBytes);
  const listed: string[] = [];
  const warnings: MessageWarning[] = [];
  let pictures = 0;
  const notShown = (name: string, details: string, line: string): void => {
    listed.push(line);
    warnings.push({
      summary: `${name} was not shown to the model`,
      details,
    });
  };
  const pictureRoom = (
    name: string,
    line: string,
    source: "attachment" | "inline",
  ): boolean => {
    if (!sees) {
      notShown(
        name,
        `${modelName} cannot see pictures. It was told a picture was attached.`,
        `${line}: a picture, not shown, because the model in use cannot see pictures.`,
      );
      return false;
    }
    if (pictures >= PICTURES_PER_MESSAGE) {
      const guidance =
        source === "attachment"
          ? ` If you need this picture to answer, use \`${SAVE_ATTACHMENT_TOOL}\` with its id on an available machine, then \`read\` the saved file. If you cannot look at it, say so.`
          : "";
      notShown(
        name,
        `A message shows the model at most ${PICTURES_PER_MESSAGE} pictures.`,
        `${line}: a picture, not shown, because a message shows at most ${PICTURES_PER_MESSAGE}.${guidance}`,
      );
      return false;
    }
    return true;
  };
  for (const item of input) {
    if (item.type === "text") {
      continue;
    }
    if (item.type === "image") {
      const inline = dataUrlPicture(item.url);
      if (inline === null) {
        listed.push(
          `A picture at ${item.url}: not shown; it was given as an address, which bb does not fetch.`,
        );
        continue;
      }
      const bytes = Math.floor((inline.data.length * 3) / 4);
      const line = `A picture given inline (${inline.mimeType}, ${sizeText(bytes)})`;
      if (!PICTURE_TYPES.has(inline.mimeType)) {
        listed.push(
          `${line}: not shown; the model is shown PNG, JPEG, GIF and WebP only.`,
        );
        continue;
      }
      if (!pictureRoom("A picture", line, "inline")) {
        continue;
      }
      if (bytes <= limits.maxBytes) {
        pictures += 1;
        blocks.push({ type: "image", ...inline });
        listed.push(`${line}: shown above as a picture.`);
        continue;
      }
      const shown = await madeSmaller(
        Buffer.from(inline.data, "base64"),
        inline.mimeType,
        args,
      );
      if (typeof shown === "string") {
        notShown(
          "A picture",
          `It is ${sizeText(bytes)}, over the ${most} a picture can be, and ${shown}.`,
          `${line}: not shown, because it is over ${most} and ${shown}.`,
        );
        continue;
      }
      pictures += 1;
      blocks.push({
        type: "image",
        mimeType: shown.mimeType,
        data: Buffer.from(shown.bytes).toString("base64"),
      });
      listed.push(
        `${line}: shown above as a picture, ${madeSmallerText(shown)}.`,
      );
      continue;
    }
    if (onMachine(item.path)) {
      listed.push(
        `${item.path}${item.hostId === undefined ? "" : ` on machine ${item.hostId}`}: a file on a machine, not attached; read it there.`,
      );
      continue;
    }
    let head: Attachment;
    try {
      head = await args.read({ path: item.path, length: HEAD_BYTES });
    } catch (error) {
      const name =
        item.type === "localFile" ? (item.name ?? item.path) : item.path;
      notShown(
        name,
        `bb could not read it: ${reasonOf(error)}`,
        `${name}: attached, but bb could not read it (${reasonOf(error)}).`,
      );
      continue;
    }
    const picture = pictureType(head.bytes);
    const mimeType =
      picture ??
      head.mimeType ??
      (item.type === "localFile" ? item.mimeType : undefined) ??
      "unknown type";
    const line = `${head.name} (${mimeType}, ${sizeText(head.sizeBytes)}), id ${item.path}`;
    if (picture !== null) {
      if (!pictureRoom(head.name, line, "attachment")) {
        continue;
      }
      if (head.sizeBytes <= limits.maxBytes) {
        pictures += 1;
        blocks.push({
          type: "text",
          text: markerOf({
            path: item.path,
            name: head.name,
            mimeType: picture,
            sizeBytes: head.sizeBytes,
          }),
        });
        listed.push(`${line}: shown above as a picture.`);
        continue;
      }
      const copy = await smallerCopy(item.path, head.name, picture, args);
      if (typeof copy === "string") {
        notShown(
          head.name,
          `It is ${sizeText(head.sizeBytes)}, over the ${most} a picture can be, and ${copy}. The model was told of it as a file.`,
          `${line}: a picture, not shown, because it is over ${most} and ${copy}.`,
        );
        continue;
      }
      pictures += 1;
      blocks.push({
        type: "text",
        text: markerOf({
          path: copy.path,
          name: head.name,
          mimeType: copy.shown.mimeType,
          sizeBytes: copy.shown.bytes.length,
        }),
      });
      listed.push(
        `${line}: shown above as a picture, ${madeSmallerText(copy.shown)}.`,
      );
      continue;
    }
    if (head.sizeBytes <= TEXT_FILE_MAX_BYTES) {
      const whole =
        head.sizeBytes <= HEAD_BYTES
          ? head
          : await args.read({ path: item.path }).catch(() => null);
      const content = whole === null ? null : textOf(whole.bytes);
      if (content !== null) {
        blocks.push({
          type: "text",
          text: `<attached-file name=${JSON.stringify(head.name)}>\n${content}\n</attached-file>`,
        });
        listed.push(`${line}: its text is above.`);
        continue;
      }
    }
    listed.push(
      `${line}: not shown${head.sizeBytes > TEXT_FILE_MAX_BYTES ? `; text is shown up to ${sizeText(TEXT_FILE_MAX_BYTES)}` : ""}.`,
    );
  }
  blocks.push({
    type: "text",
    text: `Attached to this message:\n${listed.map((line) => `- ${line}`).join("\n")}\n\`${SAVE_ATTACHMENT_TOOL}\` puts an attached file on a machine, by its id.`,
  });
  return { content: blocks, warnings };
}

interface Found {
  role: Message["role"];
  message: number;
  block: number;
  size: number;
  marker: PictureRef | null;
}

function found(messages: readonly Message[]): Found[] {
  const pictures: Found[] = [];
  messages.forEach((message, index) => {
    if (message.role !== "user" && message.role !== "toolResult") {
      return;
    }
    if (!Array.isArray(message.content)) {
      return;
    }
    message.content.forEach((block, at) => {
      if (block.type === "image") {
        pictures.push({
          role: message.role,
          message: index,
          block: at,
          size: block.data.length,
          marker: null,
        });
        return;
      }
      if (block.type === "text" && message.role === "user") {
        const marker = pictureOfMarker(block.text);
        if (marker !== null) {
          pictures.push({
            role: message.role,
            message: index,
            block: at,
            size: base64Length(marker.sizeBytes),
            marker,
          });
        }
      }
    });
  });
  return pictures;
}

export function picturesLeftOut(
  sizes: readonly number[],
  limits: PictureLimits = REQUEST_PICTURES,
): number {
  let from = 0;
  let bytes = 0;
  for (let index = 0; index < sizes.length; index++) {
    bytes += sizes[index] ?? 0;
    if (bytes <= limits.highBytes && index - from + 1 <= limits.highCount) {
      continue;
    }
    while (
      from < index &&
      (bytes > limits.lowBytes || index - from + 1 > limits.lowCount)
    ) {
      bytes -= sizes[from] ?? 0;
      from++;
    }
  }
  return from;
}

function describe(picture: Found, mimeType: string | undefined): string {
  const name =
    picture.marker === null
      ? "A picture"
      : `The picture ${picture.marker.name}`;
  const bytes = picture.marker?.sizeBytes ?? Math.floor((picture.size * 3) / 4);
  return `${name} (${mimeType ?? picture.marker?.mimeType ?? "image"}, ${sizeText(bytes)})`;
}

function anthropicMaxEdge(imageCount: number): number {
  return imageCount > 20 ? 3000 : PROVIDER_MAX_EDGE;
}

export interface ShapeArgs {
  api?: Api;
  sees: boolean;
  limits?: PictureLimits;
  read(path: string): Promise<Uint8Array>;
}

export async function shapeRequest(
  messages: readonly Message[],
  args: ShapeArgs,
): Promise<readonly Message[]> {
  const pictures = found(messages);
  if (pictures.length === 0) {
    return messages;
  }
  const leftOut = args.sees
    ? picturesLeftOut(
        pictures.map((picture) => picture.size),
        args.limits,
      )
    : pictures.length;
  const maxEdge =
    args.api === "anthropic-messages"
      ? anthropicMaxEdge(pictures.length - leftOut)
      : undefined;
  const replaced = new Map<number, Map<number, Block>>();
  const put = (picture: Found, block: Block): void => {
    const blocks = replaced.get(picture.message) ?? new Map<number, Block>();
    blocks.set(picture.block, block);
    replaced.set(picture.message, blocks);
  };
  for (const [index, picture] of pictures.entries()) {
    const content = messages[picture.message]?.content;
    const original = Array.isArray(content)
      ? content[picture.block]
      : undefined;
    const mimeType = original?.type === "image" ? original.mimeType : undefined;
    if (!args.sees) {
      put(picture, {
        type: "text",
        text: `[${describe(picture, mimeType)} was ${picture.role === "toolResult" ? "read" : "attached"} here. The model in use cannot see pictures, so it is not shown.]`,
      });
      continue;
    }
    if (index < leftOut) {
      put(picture, {
        type: "text",
        text: `[${describe(picture, mimeType)} was here. It is left out of this request to keep the request small; what was said about it still stands.]`,
      });
      continue;
    }
    try {
      const bytes =
        picture.marker === null
          ? undefined
          : await args.read(picture.marker.path);
      if (maxEdge !== undefined) {
        const data =
          bytes ??
          (original?.type === "image"
            ? Buffer.from(original.data, "base64")
            : undefined);
        const size = data && pictureSize(data);
        if (size && Math.max(size.width, size.height) > maxEdge) {
          put(picture, {
            type: "text",
            text: `[${describe(picture, mimeType)} is left out of this request: ${size.width}x${size.height} exceeds the ${maxEdge}-pixel limit per side.]`,
          });
          continue;
        }
      }
      if (bytes !== undefined && picture.marker !== null) {
        put(picture, {
          type: "image",
          mimeType: picture.marker.mimeType,
          data: Buffer.from(bytes).toString("base64"),
        });
      }
    } catch (error) {
      put(picture, {
        type: "text",
        text: `[${describe(picture, undefined)} was attached here, but bb could not read it: ${reasonOf(error)}]`,
      });
    }
  }
  if (replaced.size === 0) {
    return messages;
  }
  return messages.map((message, index) => {
    const blocks = replaced.get(index);
    if (blocks === undefined || !Array.isArray(message.content)) {
      return message;
    }
    const content = (message.content as Block[]).map(
      (block, at) => blocks.get(at) ?? block,
    );
    return { ...message, content } as Message;
  });
}

export interface AttachmentsArgs {
  threadOf(conversationId: ConversationId): Promise<string | undefined>;
  sight(model: ModelRef): PictureSight;
  shrink: PictureShrinker["shrink"];
  limits?: PictureLimits;
}

export function createAttachments(args: AttachmentsArgs): Attachments {
  let host: BridgeHost | null = null;

  async function readFor(
    threadId: string,
    request: Omit<AttachmentRequest, "threadId">,
  ) {
    if (host === null) {
      throw new Error("bb harness is not running");
    }
    return host.readAttachment({ ...request, threadId });
  }

  async function threadOf(conversationId: ConversationId): Promise<string> {
    const threadId = await args.threadOf(conversationId);
    if (threadId === undefined) {
      throw new Error("This conversation belongs to no thread");
    }
    return threadId;
  }

  async function read(
    conversationId: ConversationId,
    request: Omit<AttachmentRequest, "threadId">,
  ): Promise<Attachment> {
    return readFor(await threadOf(conversationId), request);
  }

  async function writeFor(
    threadId: string,
    request: Omit<AttachmentWriteRequest, "threadId">,
  ): Promise<{ path: string }> {
    if (host === null) {
      throw new Error("bb harness is not running");
    }
    return host.writeAttachment({ ...request, threadId });
  }

  async function write(
    conversationId: ConversationId,
    request: Omit<AttachmentWriteRequest, "threadId">,
  ): Promise<{ path: string }> {
    return writeFor(await threadOf(conversationId), request);
  }

  const shape: Attachments["shape"] = async (messages, api, context) => {
    if (found(messages).length === 0) {
      return messages;
    }
    const agent = await api.snapshot(AgentDoc, api.conversationId, context);
    const model = agent?.model;
    const known = model && api.models.getModel(model.provider, model.modelId);
    return shapeRequest(messages, {
      api: known?.api,
      sees: known?.input.includes("image") ?? true,
      ...(args.limits === undefined ? {} : { limits: args.limits }),
      read: async (path) => (await read(api.conversationId, { path })).bytes,
    });
  };

  return {
    read,

    write,

    use(next) {
      host = next;
    },

    shape,

    hook: hook(GenerationTask, {
      beforeRequest: async ({ messages }, api, context) => {
        const shaped = await shape(messages, api, context);
        return shaped === messages ? undefined : { messages: shaped };
      },
    }),

    async messageFor(params, model) {
      return messageOf(params.input, {
        read: (request) => readFor(params.threadId, request),
        write: (request) => writeFor(params.threadId, request),
        shrink: args.shrink,
        sight: args.sight(model),
      });
    },
  };
}
