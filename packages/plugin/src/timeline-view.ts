import type { ComponentType } from "react";
import * as v from "valibot";
import { defineService, slot } from "./contract.js";
import type { Json } from "./schema.js";

export interface TimelineProps {
  row: {
    id: string;
    threadId: string;
    turnId: string | null;
    kind: string;
    toolName: string | null;
    callId: string | null;
    status: "pending" | "completed" | "error" | "interrupted";
    startedAt: number;
    completedAt: number | null;
  };
  payload: Json;
  presentation: {
    label: { pending: string; completed: string };
    icon: { glyph: string };
    title?: string;
    detail?: string;
    suppress?: boolean;
    tint?: { light: string; dark: string };
  } | null;
  thread: { id: string; providerId: string | null };
  Original: ComponentType;
}
const choice = v.variant("kind", [
  v.strictObject({ kind: v.literal("extension") }),
  v.strictObject({ kind: v.literal("provider") }),
  v.strictObject({
    kind: v.literal("tools"),
    names: v.pipe(v.array(v.pipe(v.string(), v.nonEmpty())), v.nonEmpty()),
  }),
]);
export const TimelineViews = defineService(
  "threads/timeline-view",
  {
    timeline: Object.freeze({ ...slot<TimelineProps>(), options: choice }),
  },
  { on: "app" },
);
export function readTimeline(id: string, value: unknown) {
  const input = v.parse(choice, value);
  if (input.kind === "extension" && !/^[a-z0-9-]+$/u.test(id))
    throw Error("Expected a lowercase timeline kind");
  if (input.kind === "tools") {
    if (new Set(input.names).size !== input.names.length)
      throw Error("Duplicate tool name");
    Object.freeze(input.names);
  }
  return Object.freeze(input);
}
