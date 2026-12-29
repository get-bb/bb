import type { StorageApi } from "@get-bb/plugin";
import { dockerfileSchema } from "./contract.js";
import { readStandardDockerfile, readStandardImage } from "./standard-image.js";

const key = "dockerfile-override";

export function imageDefinition(ctx: { storage: Pick<StorageApi, "kv"> }) {
  return {
    async get() {
      const stored = await ctx.storage.kv.get<unknown>(key);
      return stored === undefined
        ? { dockerfile: await readStandardDockerfile(), customized: false }
        : { dockerfile: dockerfileSchema.parse(stored), customized: true };
    },
    async set(dockerfile: string) {
      const value = dockerfileSchema.parse(dockerfile);
      await readStandardImage(value);
      await ctx.storage.kv.set(key, value);
      return { dockerfile: value, customized: true };
    },
    async reset() {
      await ctx.storage.kv.delete(key);
      return { dockerfile: await readStandardDockerfile(), customized: false };
    },
  };
}

export type ImageDefinition = ReturnType<typeof imageDefinition>;
