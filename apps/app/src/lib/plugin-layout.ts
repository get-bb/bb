import { z } from "zod";
import { createLastKnownCache } from "./last-known-cache";

export function pluginLayoutScope() {
  const narrow = window.matchMedia?.("(width < 48rem)").matches;
  const touch = window.matchMedia?.("(pointer: coarse)").matches;
  return [narrow ? "narrow" : "wide", touch ? "touch" : "fine"];
}

export const threadHeaderHeights = createLastKnownCache({
  prefix: "bb.thread-header-rows",
  version: "1",
  schema: z.number().positive().max(400),
  maxEntries: 100,
});
