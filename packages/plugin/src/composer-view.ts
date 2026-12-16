import * as v from "valibot";
import { defineService, slot } from "./contract.js";

export interface FrameProps {
  part: "above" | "below";
  surface: "thread" | "new-thread";
  locked: boolean;
  enter: "send" | "queue" | "steer";
}
const layout = v.strictObject({
  title: v.pipe(v.string(), v.nonEmpty()),
  description: v.optional(v.string()),
});
export const ComposerFrames = defineService(
  "plugin/composer",
  {
    frame: Object.freeze({ ...slot<FrameProps>(), options: layout }),
  },
  { on: "app" },
);
export function readFrame(value: unknown) {
  return Object.freeze(v.parse(layout, value));
}
