import { People, Threads, type Call } from "@get-bb/plugin";
import { Database } from "@get-bb/plugin/bb-only/tables";
import { definePlugin, Refusal } from "@get-bb/plugin/server";
import { Share } from "./contract";
import { messages, images, post, readPage, readImage } from "./chat";

function human(call: Call) {
  if (call.thread !== null || call.user === null)
    throw new Refusal({
      code: "forbidden",
      message: "Only people can use chat.",
    });
  return call.user;
}

export default definePlugin({
  inject: [Database, People, Threads],
  provides: [Share],
  apply(ctx) {
    const db = ctx.database.open(messages, images);
    const share = ctx.provide(Share, {
      room(threadId, call) {
        human(call);
        return readPage(db, threadId);
      },
      earlier({ threadId, before }, call) {
        human(call);
        return readPage(db, threadId, before);
      },
      image({ threadId, id }, call) {
        human(call);
        return readImage(db, threadId, id);
      },
      async sendMessage({ threadId, text, images: uploads }, call) {
        const authorId = human(call);
        if ((await ctx.people.list()).length < 2)
          throw new Refusal({
            code: "conflict",
            message: "Invite someone to bb before starting a chat.",
          });
        post(db, threadId, authorId, text, uploads);
        share.refresh("room", threadId);
        return { ok: true, progress: "complete" } as const;
      },
    });
    ctx.on("people/changed", () => share.emit("changed", {}));
    ctx.on("threads/interactionPending", () => share.emit("changed", {}));
  },
});
