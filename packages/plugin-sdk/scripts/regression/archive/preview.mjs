import {
  definePlugin,
  defineRemote,
  defineService,
  remote,
} from "archived-sdk/next";
import { schema } from "./wire.mjs";

export const data = defineService("archive:data", { echo: remote(schema) });
const files = defineService("disk:files", {
  read: remote({ ...schema, method: "read.v1" }),
});
const descriptor = defineRemote({ "read.v1": schema }, { read: "read.v1" });

export function server(record) {
  async function apply(ctx) {
    ctx.effect(() => () => record("dispose"));
    ctx.provide(data, { echo: async (input) => input });
    const [source] = await ctx.remote.discover(descriptor, "read");
    const explicit = ctx.remote.connect("named", descriptor);
    const alias = OLD_BUILDERS ? ctx.remote.files : ctx.files;
    for (const client of [alias, explicit, source])
      record(await client.read("value"));
  }
  return definePlugin({ remotes: { files }, apply });
}
