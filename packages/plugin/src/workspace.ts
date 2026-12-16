import * as v from "valibot";
import { defineService, method, local } from "./contract.js";

const id = v.pipe(v.string(), v.nonEmpty());
export const Environments = defineService("environments", {
  location: method({
    id,
    output: v.object({
      id,
      hostId: id,
      projectId: id,
      path: v.nullable(v.string()),
    }),
  }),
});

export const fileInput = v.strictObject({ rootPath: id, path: id });
export const fileContent = v.object({
  content: v.string(),
  contentEncoding: v.picklist(["utf8", "base64"]),
  sizeBytes: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
});
export const Files = defineService("files", {
  read: local<
    (
      hostId: string,
      input: v.InferOutput<typeof fileInput>,
    ) => Promise<v.InferOutput<typeof fileContent>>
  >(),
});
