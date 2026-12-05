import { s, type Infer } from "./schema.ts";

/** The answer of a manifest's optional itemQuery (protocol page 1). */
export const workspaceItems = s.object({
  items: s.array(
    s.object({
      label: s.string(),
      detail: s.optional(s.string()),
      path: s.string(),
      updatedAt: s.number(),
    }),
  ),
});
export type WorkspaceItem = Infer<typeof workspaceItems>["items"][number];
