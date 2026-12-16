import * as v from "valibot";
import { defineService, slot } from "./contract.js";
import type { Json } from "./schema.js";

export interface ThreadViewProps {
  threadId: string;
  openTab(id: string, options: { title: string; params: Json }): boolean;
  toThread(threadId: string): void;
}
export interface ThreadDirectiveProps extends ThreadViewProps {
  source: string;
  attributes: Readonly<Record<string, string>>;
}
export interface ThreadActionTabProps extends ThreadViewProps {
  params: Json;
}
const nonempty = v.pipe(v.string(), v.nonEmpty());
const actionTabOptions = v.strictObject({
  title: nonempty,
  icon: nonempty,
  layout: v.optional(v.picklist(["flush", "padded"])),
});
export function readThreadTabOptions(value: unknown) {
  return Object.freeze(v.parse(actionTabOptions, value));
}
export const ThreadView = defineService(
  "threads/view",
  {
    banner: slot<ThreadViewProps>(),
    directive: slot<ThreadDirectiveProps>(),
    actionTab: Object.freeze({
      ...slot<ThreadActionTabProps>(),
      options: actionTabOptions,
    }),
  },
  { on: "app" },
);
