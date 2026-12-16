import { definePlugin } from "@get-bb/plugin/server";
import { Messages } from "./api.js";
import { register } from "./server.mjs";
export default async function owner(bb) {
  let publication;
  const current = await register(bb, () => publication.refresh("current"));
  return definePlugin({
    provides: [Messages],
    apply(ctx) {
      publication = ctx.provide(Messages, { current });
    },
  });
}
