import { s, type Infer } from "./schema.ts";

/** The answer of a manifest's optional itemQuery (protocol page 1). */
export const workspaceItems = s.object({
  summary: s.optional(s.string()),
  items: s.array(
    s.object({
      label: s.string(),
      detail: s.optional(s.string()),
      status: s.optional(
        s.enum([
          "none",
          "unread-error",
          "waiting-for-input",
          "working-draft",
          "plan-mode",
          "runtime",
          "workflow",
          "queued-failed",
          "unread-success",
          "background-agent",
          "background-command",
          "queued-waiting",
          "draft",
        ]),
      ),
      path: s.string(),
      updatedAt: s.number(),
    }),
  ),
});
export type WorkspaceItem = Infer<typeof workspaceItems>["items"][number];
