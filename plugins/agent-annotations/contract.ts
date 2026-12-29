import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";
import {
  annotationRecordSchema,
  annotationUpdateSchema,
} from "./annotations.js";

const savedSchema = z.object({ id: z.string() }).strict();

export const AgentAnnotations = defineService("agent-annotations", {
  update: method({
    access: "everyone",
    input: annotationUpdateSchema,
    output: savedSchema,
    alias: "update",
  }),
  save: method({
    access: "everyone",
    input: annotationRecordSchema,
    output: savedSchema,
    alias: "save",
  }),
});
