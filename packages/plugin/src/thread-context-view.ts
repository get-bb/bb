import type { RefCallback } from "react";
import * as v from "valibot";
import { defineService, slot } from "./contract.js";
import type { ThreadPosition } from "./app-views.js";

export type SegmentProps = ThreadPosition & {
  part: "summary" | "action" | "details";
  segments: readonly { key: string; pluginId: string }[];
  isExpanded: boolean;
  onToggle(): void;
  toggleRef: RefCallback<HTMLElement>;
  collapseRef: RefCallback<HTMLElement>;
};
export type ItemProps =
  | SegmentProps
  | (ThreadPosition & { part: "row" | "section" });
const text = v.pipe(v.string(), v.nonEmpty());
const group = { title: text, group: text, order: v.optional(v.number()) };
const extra = {
  action: v.optional(v.boolean()),
  details: v.optional(v.boolean()),
};
const segment = v.strictObject({ ...group, ...extra });
const item = v.strictObject({
  ...group,
  banner: v.optional(v.strictObject(extra)),
  card: v.optional(v.picklist(["row", "section"])),
});

export const ThreadContext = defineService(
  "threads/context-view",
  {
    segment: Object.freeze({ ...slot<SegmentProps>(), options: segment }),
    contextItem: Object.freeze({ ...slot<ItemProps>(), options: item }),
  },
  { on: "app" },
);
function order(value: number | undefined) {
  if (value !== undefined && !Number.isFinite(value))
    throw Error("Expected a finite order");
}
export function readSegment(value: unknown) {
  const options = v.parse(segment, value);
  order(options.order);
  return Object.freeze(options);
}
export function readItem(value: unknown) {
  const options = v.parse(item, value);
  order(options.order);
  if (!options.banner && !options.card)
    throw Error("Expected a banner or a card");
  if (options.banner) Object.freeze(options.banner);
  return Object.freeze(options);
}
