import { defineService, event, method, state } from "@get-bb/plugin";
import { z } from "zod";

export const MAX_MESSAGE = 10000;
export const MAX_IMAGES = 4;
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
] as const;
const name = z.string().trim().min(1).max(255);
const upload = z.strictObject({
  name,
  content: z
    .string()
    .min(1)
    .max(Math.ceil(MAX_IMAGE_BYTES / 3) * 4),
});
export type ImageUpload = z.infer<typeof upload>;
const image = z.object({
  id: z.number().int(),
  name,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type ChatImage = z.infer<typeof image>;
const threadId = z.string().min(1);
const message = z.object({
  id: z.number().int(),
  authorId: z.string(),
  text: z.string(),
  sentAt: z.number().int(),
  images: z.array(image).optional(),
});
const page = z.object({ messages: z.array(message), hasMore: z.boolean() });
export type ChatMessage = z.infer<typeof message>;
export type ChatPage = z.infer<typeof page>;

export const Share = defineService(
  "bb--share",
  {
    changed: event(z.object({}), { access: "everyone" }),
    room: state({
      id: threadId,
      output: page,
      access: { thread: "viewer" },
    }),
    earlier: method({
      input: z.strictObject({ threadId, before: z.number().int().positive() }),
      output: page,
      access: { thread: "viewer" },
    }),
    image: method({
      input: z.strictObject({ threadId, id: z.number().int().positive() }),
      output: z.object({ mime: z.enum(IMAGE_TYPES), content: z.string() }),
      access: { thread: "viewer" },
    }),
    sendMessage: method({
      input: z
        .strictObject({
          threadId,
          text: z.string().trim().max(MAX_MESSAGE),
          images: z.array(upload).max(MAX_IMAGES).optional(),
        })
        .refine(
          ({ text, images }) => !!text || !!images?.length,
          "Add text or an image.",
        ),
      output: z.object({
        ok: z.literal(true),
        progress: z.literal("complete"),
      }),
      access: { thread: "editor" },
    }),
  },
  { version: "1.1" },
);
