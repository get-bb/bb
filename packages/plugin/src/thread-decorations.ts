import { defineService, local } from "./contract.js";
export interface RowBadge {
  icon: string;
  label: string;
  tone?: "default" | "running" | "success" | "error";
}
export const ThreadDecorations = defineService(
  "threads/decorations",
  {
    set: local<(threadId: string, badge: RowBadge | null) => void>(),
  },
  { on: "app" },
);
