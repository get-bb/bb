import { Mentions, Storage } from "@get-bb/plugin";
import { Lifecycle } from "@get-bb/plugin/experimental";
import { definePlugin } from "@get-bb/plugin/server";
import {
  ANNOTATION_MENTION_PROVIDER_ID,
  annotationRecordSchema,
  formatAnnotationContext,
} from "./annotations.js";
import { AgentAnnotations } from "./contract.js";

const STORAGE_PREFIX = "annotation:";

export default definePlugin({
  inject: [Lifecycle, Mentions, Storage],
  provides: [AgentAnnotations],
  apply(ctx) {
    const { kv } = ctx.storage;
    ctx.provide(AgentAnnotations, {
      async update({ id, comment }) {
        const record = annotationRecordSchema.parse(
          await kv.get(`${STORAGE_PREFIX}${id}`),
        );
        await kv.set(`${STORAGE_PREFIX}${id}`, { ...record, comment });
        return { id };
      },
      async save(annotation) {
        const id = annotation.id;
        await kv.set(`${STORAGE_PREFIX}${id}`, annotation);
        ctx.lifecycle.recordUse();
        return { id };
      },
    });
    ctx.mentions.register({
      id: ANNOTATION_MENTION_PROVIDER_ID,
      label: "Browser annotations",
      search: () => [],
      async resolve(id) {
        const parsed = annotationRecordSchema.safeParse(
          await kv.get(`${STORAGE_PREFIX}${id}`),
        );
        if (!parsed.success) {
          throw new Error("This browser annotation is no longer available");
        }
        return { context: formatAnnotationContext(parsed.data) };
      },
    });
  },
});
