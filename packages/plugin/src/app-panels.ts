import * as v from "valibot";
import { defineService, slot } from "./contract.js";
import type { Json } from "./schema.js";

const title = v.pipe(v.string(), v.nonEmpty());
const page = v.strictObject({
  title,
  icon: title,
  path: v.pipe(v.string(), v.regex(/^[a-zA-Z0-9_-]+$/)),
  hideFromNavigation: v.optional(v.boolean()),
  sidebar: v.optional(v.boolean()),
  header: v.optional(v.boolean()),
  headerTitle: v.optional(v.boolean()),
});
const panel = v.strictObject({
  title,
  icon: v.optional(title),
  layout: v.optional(v.picklist(["flush", "padded"])),
});
const toolbar = v.strictObject({ title });

export interface PageProps {
  part: "page" | "sidebar" | "header" | "headerTitle";
  subPath: string;
  search?: string;
}
export interface NewThreadProps {
  projectId: string | null;
  params: Json;
}
export interface ToolbarProps {
  threadId: string;
  tabId: string;
  url: string;
  isCompactViewport: boolean;
}

export const Pages = defineService(
  "plugin/pages",
  {
    page: Object.freeze({ ...slot<PageProps>(), options: page }),
  },
  { on: "app" },
);
export const NewThreadPanels = defineService(
  "threads/new-panels",
  {
    newPanel: Object.freeze({ ...slot<NewThreadProps>(), options: panel }),
  },
  { on: "app" },
);
export const BrowserToolbar = defineService(
  "plugin/browser-toolbar",
  {
    toolbarItem: Object.freeze({ ...slot<ToolbarProps>(), options: toolbar }),
  },
  { on: "app" },
);

export function readPage(value: unknown) {
  return Object.freeze(v.parse(page, value));
}
export function readNewPanel(value: unknown) {
  return Object.freeze(v.parse(panel, value));
}
export function readToolbar(value: unknown) {
  return Object.freeze(v.parse(toolbar, value));
}
