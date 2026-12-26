import { defineService, method } from "@get-bb/plugin";
import { z } from "zod";
import {
  annotationRecordSchema,
  annotationUpdateSchema,
} from "./annotations.js";

const savedSchema = z.object({ id: z.string() }).strict();

export const AgentAnnotations = defineService("agent-annotations", {
  update: method({
    input: annotationUpdateSchema,
    output: savedSchema,
    alias: "update",
  }),
  save: method({
    input: annotationRecordSchema,
    output: savedSchema,
    alias: "save",
  }),
});
