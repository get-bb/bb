import {
  tablesOf,
  threads,
  type PluginDatabase,
} from "@get-bb/plugin/bb-only/tables";
import {
  and,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  lt,
} from "drizzle-orm";
import { blob, index, integer, text } from "drizzle-orm/sqlite-core";
import { Refusal } from "@get-bb/plugin/server";
import { imageSize } from "image-size";
import {
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  type ChatImage,
  type ChatPage,
  type ImageUpload,
} from "./contract";

const PAGE_SIZE = 50;
export const messages = tablesOf("bb--share")(
  "messages",
  {
    id: integer("id").primaryKey(),
    threadId: text("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    authorId: text("author_id").notNull(),
    text: text("text").notNull(),
    sentAt: integer("sent_at").notNull(),
  },
  (row) => [
    index("bb__share__messages_thread_id_idx").on(row.threadId, row.id),
  ],
);

export const images = tablesOf("bb--share")(
  "images",
  {
    id: integer("id").primaryKey(),
    messageId: integer("message_id")
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    mime: text("mime", { enum: IMAGE_TYPES }).notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    bytes: blob("bytes", { mode: "buffer" }).notNull(),
  },
  (row) => [index("bb__share__images_message_id_idx").on(row.messageId)],
);

function decode(uploads: ImageUpload[]) {
  let remaining = MAX_IMAGE_BYTES;
  return uploads.map(({ name, content }) => {
    const bytes = Buffer.from(content, "base64");
    remaining -= bytes.length;
    if (remaining < 0)
      throw new Refusal({
        code: "invalid",
        message: "Images must total 10 MB or less.",
      });
    const invalid = new Refusal({
      code: "invalid",
      message: "Choose a PNG, JPEG, WebP or GIF image.",
    });
    if (bytes.toString("base64") !== content) throw invalid;
    let size;
    try {
      size = imageSize(bytes);
    } catch {
      throw invalid;
    }
    const mime = IMAGE_TYPES.find(
      (type) =>
        type === (size.type === "jpg" ? "image/jpeg" : "image/" + size.type),
    );
    if (!mime || size.width < 1 || size.height < 1) throw invalid;
    if (size.width * size.height > 50_000_000)
      throw new Refusal({
        code: "invalid",
        message: "Use images smaller than 50 megapixels.",
      });
    const rotated = (size.orientation ?? 1) >= 5;
    return {
      name,
      bytes,
      mime,
      width: rotated ? size.height : size.width,
      height: rotated ? size.width : size.height,
    };
  });
}

export function post(
  db: PluginDatabase,
  threadId: string,
  authorId: string,
  text: string,
  uploads: ImageUpload[] = [],
) {
  const files = decode(uploads);
  db.transaction((tx) => {
    if (
      !tx
        .select({ id: threads.id })
        .from(threads)
        .where(and(eq(threads.id, threadId), isNull(threads.deletedAt)))
        .get()
    )
      throw new Refusal({ code: "not_found", message: "Thread not found" });
    const { id } = tx
      .insert(messages)
      .values({ threadId, authorId, text, sentAt: Date.now() })
      .returning({ id: messages.id })
      .get();
    if (files.length)
      tx.insert(images)
        .values(files.map((file) => ({ ...file, messageId: id })))
        .run();
  });
}

export function readImage(db: PluginDatabase, threadId: string, id: number) {
  const row = db
    .select({ mime: images.mime, bytes: images.bytes })
    .from(images)
    .innerJoin(messages, eq(images.messageId, messages.id))
    .innerJoin(threads, eq(messages.threadId, threads.id))
    .where(
      and(
        eq(images.id, id),
        eq(messages.threadId, threadId),
        isNull(threads.deletedAt),
      ),
    )
    .get();
  if (!row)
    throw new Refusal({ code: "not_found", message: "Image not found." });
  return { mime: row.mime, content: row.bytes.toString("base64") };
}

export function readPage(
  db: PluginDatabase,
  threadId: string,
  before?: number,
): ChatPage {
  const rows = db
    .select(getTableColumns(messages))
    .from(messages)
    .innerJoin(threads, eq(messages.threadId, threads.id))
    .where(
      and(
        eq(messages.threadId, threadId),
        isNull(threads.deletedAt),
        before === undefined ? undefined : lt(messages.id, before),
      ),
    )
    .orderBy(desc(messages.id))
    .limit(PAGE_SIZE + 1)
    .all();
  const page = rows.slice(0, PAGE_SIZE).reverse();
  const byMessage = new Map<number, ChatImage[]>();
  if (page.length) {
    const attachments = db
      .select({
        id: images.id,
        messageId: images.messageId,
        name: images.name,
        width: images.width,
        height: images.height,
      })
      .from(images)
      .where(
        inArray(
          images.messageId,
          page.map((row) => row.id),
        ),
      )
      .orderBy(images.id)
      .all();
    for (const { messageId, ...image } of attachments) {
      const group = byMessage.get(messageId) ?? [];
      group.push(image);
      byMessage.set(messageId, group);
    }
  }
  return {
    messages: page.map((row) => ({
      ...row,
      images: byMessage.get(row.id) ?? [],
    })),
    hasMore: rows.length > PAGE_SIZE,
  };
}
